import { beforeAll, describe, expect, test } from "bun:test";
import { pipeline } from "@huggingface/transformers";
import { createCodeActAgent } from "../agent/codeact/agent";
import type { ToolCallEvent } from "../agent/codeact/types";
import { MaxStepsError } from "../agent/core/loop";
import { defineTool, Type } from "../agent/core/tool";
import type {
  ChatClient,
  ChatCompletionResponse,
  ChatMessage,
  ChatOptions,
  TraceCtx,
} from "../agent/core/types";

// Transformers.js needs ONNX weights; this is the ONNX conversion of
// LiquidAI/LFM2-350M (the base repo ships safetensors only).
const MODEL = "onnx-community/LFM2-350M-ONNX";

type ChatTurn = {
  role: "system" | "user" | "assistant";
  content: string;
};

type Generator = (
  messages: ChatTurn[],
  options?: Record<string, unknown>,
) => Promise<unknown>;

const WEATHER = {
  berlin: { city: "Berlin", condition: "sunny", temperatureC: 21 },
  paris: { city: "Paris", condition: "cloudy", temperatureC: 24 },
  rome: { city: "Rome", condition: "sunny", temperatureC: 29 },
  oslo: { city: "Oslo", condition: "rainy", temperatureC: 12 },
} as const;

const getWeather = defineTool({
  name: "getWeather",
  jsName: "getWeather",
  description: "Get the current weather for a city.",
  parameters: Type.Object({
    city: Type.String({ description: "City name, for example Berlin." }),
  }),
  returns: Type.Object({
    city: Type.String(),
    condition: Type.String(),
    temperatureC: Type.Number(),
  }),
  examples: ['getWeather({ city: "Berlin" })'],
  execute: (args) => {
    const weather =
      WEATHER[args.city.trim().toLowerCase() as keyof typeof WEATHER];
    if (!weather) {
      throw new Error(
        `Unknown city: ${args.city}. Available: Berlin, Paris, Rome, Oslo.`,
      );
    }
    return weather;
  },
});

const SYSTEM_PROMPT = [
  "You are a weather assistant. You must call the getWeather tool.",
  "Reply with exactly one ```js code block and nothing else. Do not explain.",
  "Use await. Example:",
  "```js",
  'const weather = await getWeather({ city: "Berlin" });',
  "return weather;",
  "```",
].join("\n");

class Lfm2ChatClient implements ChatClient {
  constructor(private readonly generate: Generator) {}

  setTrace(_ctx: TraceCtx): void {}

  async chat(
    messages: ChatMessage[],
    options: ChatOptions = {},
  ): Promise<ChatCompletionResponse> {
    const chat: ChatTurn[] = messages.map((message) => ({
      role: message.role === "tool" ? "user" : message.role,
      content: message.content ?? "",
    }));

    const output = await this.generate(chat, {
      max_new_tokens: options.maxTokens ?? 256,
      do_sample: false,
      repetition_penalty: 1.1,
    });

    return {
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          message: {
            role: "assistant",
            content: readAssistantText(output),
          },
        },
      ],
    };
  }
}

function readAssistantText(output: unknown): string {
  if (!Array.isArray(output) || output.length === 0) {
    return "";
  }

  const generated = (output[0] as { generated_text?: unknown })?.generated_text;
  if (typeof generated === "string") {
    return generated;
  }

  if (Array.isArray(generated)) {
    const assistant = [...generated]
      .reverse()
      .find(
        (message) =>
          message?.role === "assistant" &&
          typeof message.content === "string" &&
          message.content.length > 0,
      );
    return assistant?.content ?? "";
  }

  return "";
}

let generate: Generator;

beforeAll(async () => {
  generate = (await pipeline("text-generation", MODEL, {
    dtype: "q4",
    device: "cpu",
  })) as unknown as Generator;
}, 600_000);

type RunResult = {
  calls: ToolCallEvent[];
  observation: string;
  messages: readonly ChatMessage[];
};

async function runOneStep(prompt: string): Promise<RunResult> {
  const calls: ToolCallEvent[] = [];
  const agent = createCodeActAgent({
    client: new Lfm2ChatClient(generate),
    systemPrompt: SYSTEM_PROMPT,
    tools: [getWeather],
    maxSteps: 1,
    temperature: 0,
    maxTokens: 128,
    hooks: {
      onToolCall: (event) => {
        calls.push(event);
      },
    },
  });

  let messages: readonly ChatMessage[] = agent.messages;
  try {
    await agent.prompt(prompt);
  } catch (error) {
    if (!(error instanceof MaxStepsError)) {
      throw error;
    }
    messages = error.messages;
  }

  const observation = messages
    .map((message) =>
      message.role === "user" && message.content.includes("<observation>")
        ? message.content
        : "",
    )
    .filter(Boolean)
    .join("\n");

  return { calls, observation, messages };
}

function calledCities(calls: ToolCallEvent[]): string[] {
  return calls
    .filter((call) => call.name === "getWeather")
    .map((call) =>
      String((call.args as { city?: unknown }).city ?? "").toLowerCase(),
    );
}

function logLevel(level: number, run: RunResult): void {
  console.log(`\n[level ${level}] calls:`, JSON.stringify(run.calls, null, 2));
  console.log(`[level ${level}] observation:`, run.observation.slice(0, 1200));
}

describe("code-act complexity with LFM2-350M", () => {
  test("level 1: call one city and return the result", async () => {
    const run = await runOneStep(
      "Get the weather in Berlin and return the result.",
    );
    logLevel(1, run);

    expect(calledCities(run.calls)).toContain("berlin");
    expect(run.observation).toContain("Berlin");
  }, 480_000);

  test("level 2: call one city and extract a field", async () => {
    const run = await runOneStep(
      "Get the weather in Paris and return weather.temperatureC.",
    );
    logLevel(2, run);

    expect(calledCities(run.calls)).toContain("paris");
    expect(run.observation).toMatch(/return:\s*24\b/);
  }, 480_000);

  test("level 3: compare two cities", async () => {
    const run = await runOneStep(
      "Get the weather in Berlin and Paris. Return the city with the higher temperature.",
    );
    logLevel(3, run);

    expect(calledCities(run.calls)).toEqual(
      expect.arrayContaining(["berlin", "paris"]),
    );
    expect(run.observation).toContain("Paris");
  }, 480_000);

  test("level 4: aggregate three cities", async () => {
    const run = await runOneStep(
      "Get the weather in Berlin, Paris, and Rome. Return the city with the highest temperature.",
    );
    logLevel(4, run);

    expect(calledCities(run.calls)).toEqual(
      expect.arrayContaining(["berlin", "paris", "rome"]),
    );
    expect(run.observation).toContain("Rome");
  }, 480_000);

  test("level 5: recover from a tool error", async () => {
    const run = await runOneStep(
      "Get the weather in Atlantis. If it fails, get the weather in Berlin instead and return Berlin's weather.",
    );
    logLevel(5, run);

    expect(calledCities(run.calls)).toEqual(
      expect.arrayContaining(["atlantis", "berlin"]),
    );
    expect(run.observation).toContain("Berlin");
  }, 480_000);
});
