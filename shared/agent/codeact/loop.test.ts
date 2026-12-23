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

const stopTool = defineTool({
  name: "stop",
  jsName: "stop",
  description: "Stop the run.",
  parameters: Type.Object({}),
  execute: (_args, ctx) => {
    ctx.stop();
    return "stopped";
  },
});

function userMessages(messages: readonly ChatMessage[]): string[] {
  return messages
    .filter((m) => m.role === "user")
    .map((m) => (typeof m.content === "string" ? m.content : ""));
}

describe("codeActLoop", () => {
  test("runs a tool from a js block and feeds back the observation", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion('```js\nreturn await add({ a: 2, b: 3 });\n```'),
        completion('```js\nawait stop({}); return "done";\n```'),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [addTool, stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    expect(result.steps).toBe(2);
    expect(userMessages(result.messages)[1]).toContain("return: 5");
  });

  test("keeps state across blocks", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion("```js\nstate.x = 41; return state.x;\n```"),
        completion("```js\nstate.x = state.x + 1; await stop({}); return state.x;\n```"),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    expect(result.steps).toBe(2);
    expect(userMessages(result.messages)[1]).toContain("return: 41");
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

    const result = await codeActLoop({
      client: new FakeChatClient([
        completion('```js\nreturn await fail({});\n```'),
        completion('```js\nawait stop({}); return "done";\n```'),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [failTool, stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    expect(result.steps).toBe(2);
    expect(userMessages(result.messages)[1]).toContain("boom");
  });

  test("throws after maxSteps", async () => {
    await expect(
      codeActLoop({
        client: new FakeChatClient([completion("```js\nreturn 1;\n```")]),
        messages: [{ role: "user", content: "go" }],
        tools: [],
        maxSteps: 1,
        cwd: "/tmp",
      }),
    ).rejects.toThrow("maxSteps");
  });

  test("transpiles TypeScript blocks", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion("```ts\nconst x: number = 2;\nawait stop({});\n```"),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [stopTool],
      maxSteps: 2,
      cwd: "/tmp",
    });

    // stop() ends the tool call with StopRun(value="stopped"), so the
    // block's return value is the stop value, not x.
    expect(userMessages(result.messages)[1]).toContain("return: stopped");
  });

  test("exposes direct names and the tools namespace", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion(
          '```js\nreturn [await add({ a: 1, b: 2 }), await tools.add({ a: 2, b: 3 })];\n```',
        ),
        completion('```js\nawait stop({}); return "done";\n```'),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [addTool, stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    expect(userMessages(result.messages)[1]).toMatch(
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

    const result = await codeActLoop({
      client: new FakeChatClient([
        completion('```js\nreturn await getObject({});\n```'),
        completion('```js\nawait stop({});\n```'),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [objectTool, stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    // getObject returns raw { hello: "world" }, rendered via util.inspect
    expect(userMessages(result.messages)[1]).toContain("hello: 'world'");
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

    const result = await codeActLoop({
      client: new FakeChatClient([
        '```js\nawait finishRun({});\nreturn "should not run";\n```',
      ].map(completion)),
      messages: [{ role: "user", content: "go" }],
      tools: [finishTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    expect(result.finishReason).toBe("stop");
    expect(result.steps).toBe(1);
    expect(userMessages(result.messages)[1]).toContain("return: done");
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
    const finishTool = defineTool({
      name: "finish",
      jsName: "finish",
      description: "Finish.",
      parameters: Type.Object({}),
      execute: (_args, ctx) => {
        ctx.stop();
        return "ok";
      },
    });

    const client = new FakeChatClient([
      completion("```js\nreturn await add({ a: 1, b: 2 });\n```"),
      completion("```js\nawait finish({});\n```"),
    ]);
    const agent = createCodeActAgent({
      client,
      systemPrompt: "be terse",
      tools: [addTool, finishTool],
      maxSteps: 3,
      cwd: "/tmp",
    });

    await agent.prompt("go");

    expect(
      agent.messages.some(
        (message) =>
          message.role === "user" && message.content.includes("<observation>"),
      ),
    ).toBe(true);
    expect(agent.messages.filter((m) => m.role === "user")).toHaveLength(3); // go + 2 observations
  });
});