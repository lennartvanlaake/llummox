import { describe, expect, test } from "bun:test";
import { setLogger } from "../../utils";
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
  execute: () => "stopped",
});

const stopOpts = { reportResult: stopTool };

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
    }, stopOpts);

    expect(result.steps).toBe(2);
    expect(userMessages(result.messages)[1]).toContain("return: 5");
  });

  test("keeps state across blocks", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion("```js\nstate.x = 41; void 0;\n```"),
        completion("```js\nreturn state.x + 1;\n```"),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [],
      maxSteps: 3,
      cwd: "/tmp",
    });

    // Block 1: sets state.x = 41 (void 0 → undefined, doesn't stop).
    // Block 2: returns 42 with no tool calls — autoReport stops the run.
    expect(result.steps).toBe(2);
    // Observation from step 1 (index 1) shows undefined; step 2 (index 2) shows 42.
    expect(userMessages(result.messages)[2]).toContain("return: 42");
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
    }, stopOpts);

    expect(result.steps).toBe(2);
    expect(userMessages(result.messages)[1]).toContain("boom");
  });

  test("no-code replies are followed by an observation, never two trailing assistants", async () => {
    const client = new FakeChatClient([
      completion("finishPlanning(\"done\") — no code fence"),
      completion("still no code fence"),
    ]);

    await expect(codeActLoop({
      client,
      messages: [{ role: "user", content: "go" }],
      tools: [],
      maxSteps: 2,
      cwd: "/tmp",
    })).rejects.toThrow("maxSteps");

    expect(client.calls).toHaveLength(2);
    for (const call of client.calls) {
      expect(call.messages.at(-1)?.role).not.toBe("assistant");
    }
    expect(client.calls[1]?.messages.at(-1)?.role).toBe("user");
  });

  test("throws after maxSteps", async () => {
    await expect(
      codeActLoop({
        // Plain text with no code block — nothing executes, maxSteps exhausted.
        client: new FakeChatClient([completion("plain text, no code block")]),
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
    }, stopOpts);

    // The stop tool returns "stopped", which becomes the block value.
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
    }, stopOpts);

    expect(userMessages(result.messages)[1]).toMatch(
      /return: \[\s*3,\s*5\s*\]/,
    );
  });

  test("returns the value of a trailing expression without an explicit return", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion('```js\nadd({ a: 2, b: 3 });\n```'),
        completion('```js\nawait stop({});\n```'),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [addTool, stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    }, stopOpts);

    expect(userMessages(result.messages)[1]).toContain("return: 5");
  });

  test("logs returned data values without executing errors", async () => {
    const lines: string[] = [];
    const capture = {
      info: (msg: string) => lines.push(msg),
      warn: () => {},
      error: () => {},
      debug: () => {},
    };
    setLogger(capture as unknown as Parameters<typeof setLogger>[0]);
    await codeActLoop({
      client: new FakeChatClient([
        completion('```js\nconst v = { pages: ["a", "b"] }; v\n```'),
        completion("```js\nawait stop({});\n```"),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [stopTool],
      maxSteps: 3,
      cwd: "/tmp",
    }, stopOpts);
    setLogger({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as unknown as Parameters<typeof setLogger>[0]);

    expect(lines.some((line) => line.includes("[data]"))).toBe(true);
    expect(lines.some((line) => line.includes("pages"))).toBe(true);
  });

  test("warns on blocks with neither tool calls nor data access", async () => {
    const warnings: string[] = [];
    const client = new FakeChatClient([
      completion("```js\nconst x = 1 + 1;\n```"),
      completion("```js\nworkspace.preflight.research\n```"),
      completion("```js\nadd({ a: 1, b: 2 });\n```"),
      completion("```js\nawait stop({});\n```"),
    ]);

    await codeActLoop({
      client,
      messages: [{ role: "user", content: "go" }],
      tools: [addTool, stopTool],
      maxSteps: 4,
      cwd: "/tmp",
    }, {
      ...stopOpts,
      workspace: { preflight: { research: { tree: [] } } },
      hooks: {
        onCodeEnd: (r) => {
          if (r.warnings) warnings.push(...r.warnings);
        },
      },
    });

    expect(warnings.filter((w) => w.includes("neither a tool call"))).toHaveLength(1);
  });

  test("auto-awaits a trailing tool call expression", async () => {
    const result = await codeActLoop({
      client: new FakeChatClient([
        completion('```js\ngetObject({});\n```'),
        completion('```js\nawait stop({});\n```'),
      ]),
      messages: [{ role: "user", content: "go" }],
      tools: [
        defineTool({
          name: "get object",
          jsName: "getObject",
          description: "Return an object.",
          parameters: Type.Object({}),
          execute: () => ({ hello: "world" }),
        }),
        stopTool,
      ],
      maxSteps: 3,
      cwd: "/tmp",
    }, stopOpts);

    expect(userMessages(result.messages)[1]).toContain(
      "return: { hello: 'world' }",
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
    }, stopOpts);

    // getObject returns raw { hello: "world" }, rendered via util.inspect
    expect(userMessages(result.messages)[1]).toContain("hello: 'world'");
  });

  test("stops when the configured report tool is called", async () => {
    const finishTool = defineTool({
      name: "finish run",
      jsName: "finishRun",
      description: "Finish the run.",
      parameters: Type.Object({}),
      execute: () => "done",
    });

    const result = await codeActLoop({
      client: new FakeChatClient([completion(
        '```js\nawait finishRun({});\nreturn "should not run";\n```',
      )]),
      messages: [{ role: "user", content: "go" }],
      tools: [finishTool],
      maxSteps: 3,
      cwd: "/tmp",
    }, { reportResult: finishTool });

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
      "declare function updateTask({ status?: string }): any;",
    );
    expect(docs).toContain(" * Update a task.");
    expect(typeof bindings.namespace.update_task).toBe("function");
  });

  test("docs render TS declarations with JSDoc params and injected declarations", () => {
    const tool = defineTool({
      name: "Get weather",
      description: "Get the current weather.",
      parameters: Type.Object({
        city: Type.String({ description: "city name" }),
      }),
      execute: () => ({ temp: 20 }),
    });
    const bindings = bindTools([tool], { cwd: "/tmp" });
    const docs = renderToolDocs(bindings.tools, {
      declarations: ["declare const data: { city: string }"],
    });

    expect(docs).toContain("## Declarations");
    expect(docs).toContain("declare const data: { city: string }");
    expect(docs).toContain("## Data access");
    expect(docs).toContain("data.city");
    expect(docs).toContain("workspace.<path>");
    expect(docs).toContain("ONLY the globals declared below and the tools listed above are available.");
    expect(docs).toContain("neither Node.js nor browser/Window APIs");
    expect(docs).toContain(" * @param city - city name");
    expect(docs).toContain("declare function getWeather({ city: string }): any;");
    expect(docs).not.toContain("Promise<");
    expect(docs).toContain('exampleTool("exampleArg")');
  });

  test("tool docs render null-parameter tools as no-arg functions", () => {
    const tool = defineTool({
      name: "Get status",
      description: "Read status.",
      parameters: Type.Null(),
      execute: () => ({ ok: true }),
    });
    const bindings = bindTools([tool], { cwd: "/tmp" });
    const docs = renderToolDocs(bindings.tools);
    expect(docs).toContain("declare function getStatus(): any;");
    expect(docs).not.toContain("getStatus(args: any)");
  });

  test("tool docs list only the tools actually bound", () => {
    const bindings = bindTools([addTool], { cwd: "/tmp" });
    const docs = renderToolDocs(bindings.tools);
    expect(docs).toContain("Available tools: `add`");
    expect(docs).not.toContain("bash");
    expect(docs).not.toContain("All tools are in scope");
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
      execute: () => "ok",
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
      reportResult: finishTool,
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

  describe("reportResult", () => {
    function makeReportTool() {
      const calls: unknown[] = [];
      const tool = defineTool({
        name: "Report result",
        jsName: "reportResult",
        description: "Report the final result.",
        parameters: Type.Any(),
        execute: (value) => {
          calls.push(value);
          return "ok";
        },
      });
      return { tool, calls };
    }

    test("model calling reportResult directly stops the run with its value", async () => {
      const { tool, calls } = makeReportTool();
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nawait reportResult({ answer: 42 });\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: tool },
      );

      expect(result.finishReason).toBe("stop");
      expect(result.steps).toBe(1);
      expect(calls).toEqual([{ answer: 42 }]);
    });

    test("await-less reportResult stops the run and still records its value", async () => {
      const { tool, calls } = makeReportTool();
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nreportResult({ answer: 42 });\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: tool },
      );

      expect(result.finishReason).toBe("stop");
      expect(result.steps).toBe(1);
      expect(calls).toEqual([{ answer: 42 }]);
    });

    test("autoReport calls reportResult with the block's returned value", async () => {
      const { tool, calls } = makeReportTool();
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion("```js\nreturn { answer: 42 };\n```"),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: tool },
      );

      expect(result.finishReason).toBe("stop");
      expect(result.steps).toBe(1);
      expect(calls).toEqual([{ answer: 42 }]);
    });

    test("bare expressions do not auto-report or stop the run", async () => {
      const { tool, calls } = makeReportTool();
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion("```js\nstate.explored = true\nstate.explored\n```"),
            completion("```js\nreturn { answer: 42 };\n```"),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: tool },
      );

      expect(result.steps).toBe(2);
      expect(calls).toEqual([{ answer: 42 }]);
    });

    test("autoReport does not call reportResult when a tool was used", async () => {
      const { tool, calls } = makeReportTool();
      await codeActLoop(
        {
          client: new FakeChatClient([
            completion("```js\nreturn await add({ a: 1, b: 2 });\n```"),
            completion('```js\nawait reportResult({ answer: 7 });\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [addTool],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: tool },
      );

      expect(calls).toEqual([{ answer: 7 }]);
    });

    test("reportResult is registered as a tool and rendered in docs", async () => {
      const { tool } = makeReportTool();
      const client = new FakeChatClient([
        completion("```js\nreturn 1;\n```"),
      ]);
      await codeActLoop(
        {
          client,
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 2,
          cwd: "/tmp",
        },
        { reportResult: tool },
      );

      const firstCallMessages = client.calls[0]!.messages;
      const system = firstCallMessages.find((m) => m.role === "system");
      expect(system).toBeDefined();
      expect(system!.content).toContain("reportResult");
      expect(system!.content).toContain("Report the final result.");
    });

    test("warnReturn message mentions the reportResult tool name", async () => {
      const { tool } = makeReportTool();
      const warnings: string[] = [];
      await codeActLoop(
        {
          client: new FakeChatClient([
            completion("```js\nreturn 1;\n```"),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 2,
          cwd: "/tmp",
        },
        {
          reportResult: tool,
          hooks: {
            onCodeEnd: (r) => {
              if (r.warnings) warnings.push(...r.warnings);
            },
          },
        },
      );

      expect(warnings.some((w) => w.includes("reportResult"))).toBe(true);
    });

    test("warns on async IIFEs and function definitions but allows plain await", async () => {
      const { tool } = makeReportTool();
      const warnings: string[] = [];
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\n(async () => { const x = 1; })();\n```'),
            completion('```js\nfunction helper() { return 1; }\n```'),
            completion('```js\nconst value = await add({ a: 1, b: 2 });\n```'),
            completion('```js\nreportResult("done");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [addTool],
          maxSteps: 4,
          cwd: "/tmp",
        },
        {
          reportResult: tool,
          hooks: {
            onCodeEnd: (r) => {
              if (r.warnings) warnings.push(...r.warnings);
            },
          },
        },
      );

      const wrappingWarnings = warnings.filter((w) =>
        w.includes("Call tools directly instead of wrapping them"),
      );
      expect(wrappingWarnings).toHaveLength(2);
      expect(wrappingWarnings[0]).toContain("async IIFE");
      expect(wrappingWarnings[1]).toContain("function definition");
    });

    test("block errors are fed back and do not trigger reportFailure", async () => {
      const failures: unknown[] = [];
      const { tool: resultTool } = makeReportTool();
      const failureTool = defineTool({
        name: "Report failure",
        jsName: "reportFailure",
        description: "Report a failure.",
        parameters: Type.Any(),
        execute: (value) => {
          failures.push(value);
          return "ok";
        },
      });
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nfind([1], (x) => x > 0);\n```'),
            completion('```js\nreportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: resultTool, reportFailure: failureTool },
      );

      expect(result.steps).toBe(2);
      expect(failures).toEqual([]);
      expect(userMessages(result.messages)[1]).toContain("find is not defined");
    });

    test("block errors are reported through onCodeEnd", async () => {
      const { tool: resultTool } = makeReportTool();
      const errors: string[] = [];
      await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nfind([1], (x) => x > 0);\n```'),
            completion('```js\nreportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        {
          reportResult: resultTool,
          hooks: {
            onCodeEnd: (r) => {
              if (r.error) errors.push(r.error);
            },
          },
        },
      );

      expect(errors).toEqual(["ReferenceError: find is not defined"]);
    });

    test("undefined function call is fed back as an error, not a crash", async () => {
      const { tool: resultTool } = makeReportTool();
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nnonexistingfunction();\n```'),
            completion('```js\nreportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: resultTool },
      );

      expect(result.steps).toBe(2);
      expect(userMessages(result.messages)[1]).toContain(
        "nonexistingfunction is not defined",
      );
    });

    test("unawaited rejecting tool call does not become an unhandled rejection", async () => {
      const errors: string[] = [];
      const { tool: resultTool } = makeReportTool();
      const failingTool = defineTool({
        name: "bash",
        jsName: "bash",
        description: "Run a shell command.",
        parameters: Type.Object({ cmd: Type.String() }),
        execute: () => {
          throw new Error("bash exploded");
        },
      });

      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nbash({ cmd: "ls" });\n```'),
            completion('```js\nreportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [failingTool],
          maxSteps: 3,
          cwd: "/tmp",
        },
        {
          reportResult: resultTool,
          hooks: {
            onToolError: ({ error }) => errors.push(error.message),
          },
        },
      );

      expect(errors).toContain("bash: bash exploded");
    });

    test("thrown onCodeStart hook is fed back as an error observation", async () => {
      const { tool: resultTool } = makeReportTool();
      let calls = 0;
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nconsole.log("hi");\n```'),
            completion('```js\nawait reportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        {
          reportResult: resultTool,
          hooks: {
            onCodeStart: () => {
              if (calls++ === 0) throw new Error("hook exploded");
            },
          },
        },
      );

      expect(result.steps).toBe(2);
      expect(userMessages(result.messages)[1]).toContain("hook exploded");
    });

    test("thrown block middleware error is fed back as an error observation", async () => {
      const { tool: resultTool } = makeReportTool();
      let calls = 0;
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nvoid 0;\n```'),
            completion('```js\nawait reportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        {
          reportResult: resultTool,
          hooks: {
            middleware: {
              blockMiddlewares: [
                async (_ctx, next) => {
                  if (calls++ === 0) throw new Error("middleware exploded");
                  return next();
                },
              ],
            },
          },
        },
      );

      expect(result.steps).toBe(2);
      expect(userMessages(result.messages)[1]).toContain("middleware exploded");
    });

    test("unawaited async IIFE error is fed back, not an unhandled rejection", async () => {
      const { tool: resultTool } = makeReportTool();
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\n(async () => { await bash({ cmd: "ls" }); })();\n```'),
            completion('```js\nreportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: resultTool },
      );

      expect(result.steps).toBe(2);
      expect(userMessages(result.messages)[1]).toContain("bash is not defined");
    });

    test("auto-report failure is fed back as an error observation", async () => {
      const reportTool = defineTool({
        name: "Report subtask result",
        jsName: "reportResult",
        description: "Report a result.",
        parameters: Type.Any(),
        execute: () => {
          throw new Error("auto-report exploded");
        },
      });
      const result = await codeActLoop(
        {
          client: new FakeChatClient([
            completion('```js\nreturn 42;\n```'),
            completion('```js\nawait reportResult("recovered");\n```'),
          ]),
          messages: [{ role: "user", content: "go" }],
          tools: [],
          maxSteps: 3,
          cwd: "/tmp",
        },
        { reportResult: reportTool },
      );

      expect(result.steps).toBe(2);
      expect(userMessages(result.messages)[1]).toContain("auto-report exploded");
    });
  });
});