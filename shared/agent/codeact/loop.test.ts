import { describe, expect, test } from "bun:test";
import { defineTool, Type } from "../core/tool";
import type { AnyTool, ChatMessage } from "../core/types";
import { completion, FakeChatClient } from "../testHelpers";
import { createCodeActAgent } from "./agent";
import { bindTools } from "./bindings";
import { collectTools } from "./collect";
import { renderToolDocs } from "./docs";
import { codeActLoop } from "./loop";

const addTool = defineTool({
  name: "add",
  jsName: "add",
  description: "Add two integers.",
  parameters: Type.Object({
    a: Type.Integer(),
    b: Type.Integer(),
  }),
  execute: (args) => args.a + args.b,
});

async function runLoop(
  responses: string[],
  tools: AnyTool[] = [addTool],
  maxSteps = 6,
) {
  const client = new FakeChatClient(
    responses.map((text) => completion(text)),
  );
  const messages: ChatMessage[] = [{ role: "user", content: "go" }];
  return codeActLoop({
    client,
    messages,
    tools,
    maxSteps,
    cwd: "/tmp",
  });
}

function observationText(messages: readonly ChatMessage[]): string {
  return messages
    .map((message) => (message.role === "user" ? message.content : ""))
    .join("\n");
}

describe("codeActLoop", () => {
  test("runs a tool from a js block and feeds back the observation", async () => {
    const result = await runLoop([
      "```js\nreturn await add({ a: 2, b: 3 });\n```",
      "The answer is 5.",
    ]);

    expect(result.text).toBe("The answer is 5.");
    expect(result.steps).toBe(2);
    expect(observationText(result.messages)).toContain("return: 5");
  });

  test("keeps state across blocks", async () => {
    const result = await runLoop([
      "```js\nstate.x = 41;\nreturn state.x;\n```",
      "```js\nreturn state.x + 1;\n```",
      "42",
    ], []);

    expect(result.text).toBe("42");
    expect(result.steps).toBe(3);
    expect(observationText(result.messages)).toContain("return: 42");
  });

  test("feeds tool errors back to the model", async () => {
    const failTool = defineTool({
      name: "fail",
      description: "Always fails.",
      parameters: Type.Object({}),
      execute: () => {
        throw new Error("boom");
      },
    });

    const result = await runLoop([
      "```js\nreturn await fail({});\n```",
      "recovered",
    ], [failTool]);

    expect(result.text).toBe("recovered");
    expect(observationText(result.messages)).toContain("boom");
  });

  test("throws after maxSteps", async () => {
    await expect(
      runLoop(["```js\nreturn 1;\n```"], [], 1),
    ).rejects.toThrow("maxSteps");
  });

  test("transpiles TypeScript blocks", async () => {
    const result = await runLoop([
      "```ts\nconst x: number = 2;\nreturn x;\n```",
      "done",
    ], []);

    expect(observationText(result.messages)).toContain("return: 2");
  });

  test("exposes direct names and the tools namespace", async () => {
    const result = await runLoop([
      "```js\nreturn [await add({ a: 1, b: 2 }), await tools.add({ a: 2, b: 3 })];\n```",
      "done",
    ]);

    expect(observationText(result.messages)).toMatch(
      /return: \[\s*3,\s*5\s*\]/,
    );
  });

  test("returns raw objects from tools", async () => {
    const objectTool = defineTool({
      name: "get object",
      jsName: "getObject",
      description: "Return an object.",
      parameters: Type.Object({}),
      execute: () => ({ hello: "world" }),
    });

    const result = await runLoop([
      "```js\nconst value = await getObject({});\nreturn value.hello;\n```",
      "done",
    ], [objectTool]);

    expect(observationText(result.messages)).toContain("return: world");
  });

  test("stops when a tool calls ctx.stop()", async () => {
    const finishTool = defineTool({
      name: "finish run",
      jsName: "finishRun",
      description: "Finish the run.",
      parameters: Type.Object({}),
      execute: (_args, ctx) => {
        ctx.stop();
        return "done";
      },
    });

    const result = await runLoop([
      '```js\nawait finishRun({});\nreturn "should not run";\n```',
    ], [finishTool], 3);

    expect(result.finishReason).toBe("stop");
    expect(result.steps).toBe(1);
    expect(observationText(result.messages)).toContain("return: done");
  });

  test("derives JS names from factory keys and renders docs", async () => {
    const tool = defineTool({
      name: "Update task",
      description: "Update a task.",
      parameters: Type.Object({
        status: Type.Optional(Type.String()),
      }),
      execute: () => "ok",
    });

    const [collected] = await collectTools({ updateTaskTool: tool });
    expect(collected?.jsName).toBe("updateTask");

    const bindings = bindTools([collected!], { cwd: "/tmp" });
    const docs = renderToolDocs(bindings.tools);
    expect(docs).toContain(
      "updateTask({ status?: string }): Promise<unknown>",
    );
    expect(docs).toContain('// tool name: "Update task"');
    expect(typeof bindings.namespace.update_task).toBe("function");
  });

  test("suggests a close tool name in the namespace", () => {
    const bindings = bindTools([addTool], { cwd: "/tmp" });
    expect(() => (bindings.namespace as any).ad).toThrow(
      /Did you mean "add"/,
    );
  });

  test("keeps observations in agent history", async () => {
    const client = new FakeChatClient([
      completion("```js\nreturn await add({ a: 1, b: 2 });\n```"),
      completion("done"),
    ]);
    const agent = createCodeActAgent({
      client,
      systemPrompt: "be terse",
      tools: [addTool],
      maxSteps: 2,
      cwd: "/tmp",
    });

    await agent.prompt("go");

    expect(
      agent.messages.some(
        (message) =>
          message.role === "user" && message.content.includes("<observation>"),
      ),
    ).toBe(true);
  });
});
