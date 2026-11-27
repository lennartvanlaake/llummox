import { beforeEach, describe, expect, test } from "bun:test";
import type {
  ChatClient,
  ChatCompletionResponse,
  ChatMessage,
  ChatOptions,
} from "../shared/agent/core/types";
import { getTask, listSubtasks, listTasks } from "./crud";
import { setupDatabase } from "./db";
import { doTask, createTaskRunner, type TaskCheck } from "./doTask";

const schema = "type Schema = { summary: string }";
const subtaskSchema = "type Schema = { summary: string }";

function response(
  content: string,
  toolCalls?: ChatCompletionResponse["choices"][number]["message"]["tool_calls"],
): ChatCompletionResponse {
  return {
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content,
          ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
  };
}

function call(name: string, args: unknown) {
  return {
    id: `${name}-${Math.random()}`,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  };
}

function text(messages: ChatMessage[]) {
  return messages
    .map((message) => ("content" in message ? message.content : ""))
    .filter(Boolean)
    .join("\n");
}

function currentTaskId() {
  const task = listTasks().at(-1);
  if (!task) throw new Error("No task");
  return task.id;
}

type Mode = "happy" | "replan" | "check-fail" | "block-task";

class ScriptedClient implements ChatClient {
  workerCalls = 0;
  decomposerCalls = 0;

  constructor(private mode: Mode) {}

  async chat(
    messages: ChatMessage[],
    options: ChatOptions = {},
  ): Promise<ChatCompletionResponse> {
    const body = text(messages);
    const toolNames = options.tools?.map((tool) => tool.function.name) ?? [];

    if (options.responseFormat?.type === "json_schema") {
      const jsonSchema = options.responseFormat.json_schema
        .schema as Record<string, unknown>;
      const properties = (jsonSchema.properties ?? {}) as Record<string, unknown>;
      if ("ok" in properties) {
        return response(
          JSON.stringify({ ok: true, issues: [], missingData: [] }),
        );
      }
      return response(JSON.stringify({ summary: "merged" }));
    }

    if (toolNames.includes("Report subtask result")) {
      const index = this.workerCalls++;
      if (index === 0 && this.mode !== "happy" && this.mode !== "check-fail") {
        return response("", [
          call("Report blocking issue", {
            blockedReason: "This subtask does not match the source.",
          }),
        ]);
      }
      if (index === 0 && this.mode === "check-fail") {
        return response("", [
          call("Report subtask result", {
            resultJSON: JSON.stringify({ summary: "bad" }),
          }),
        ]);
      }
      return response("", [
        call("Report subtask result", {
          resultJSON: JSON.stringify({ summary: "good" }),
        }),
      ]);
    }

    if (toolNames.includes("Create subtask")) {
      this.decomposerCalls++;
      const replan = body.includes("Replan this task");
      const hasToolResult = messages.some((message) => message.role === "tool");

      if (replan && !hasToolResult) {
        if (this.mode === "block-task") {
          return response("", [
            call("Block task", { reason: "The source has no usable content." }),
          ]);
        }
        const failed = listSubtasks(currentTaskId()).find(
          (subtask) =>
            subtask.status === "failed" || subtask.status === "blocked",
        );
        if (!failed) throw new Error("Expected a failed subtask");
        return response("", [
          call("Cancel subtask", {
            subtaskId: failed.id,
            reason: "Incorrect subtask; replacing it.",
          }),
          call("Create subtask", {
            title: "Replacement",
            description: "Do the work correctly.",
            kind: "page",
            input: { source: "index.html" },
            reportSchema: subtaskSchema,
          }),
        ]);
      }

      if (!hasToolResult) {
        return response("", [
          call("Create subtask", {
            title: "First",
            description: "Do the first unit of work.",
            kind: "page",
            input: { source: "index.html" },
            reportSchema: subtaskSchema,
          }),
        ]);
      }

      return response(".");
    }

    return response(".");
  }
}

const passingTaskCheck: TaskCheck = {
  id: "always",
  scope: "task",
  run: () => ({ passed: true, details: "ok" }),
};

function config(client: ChatClient, checks: TaskCheck[] = [passingTaskCheck]) {
  return {
    client,
    cwd: "/tmp",
    prompt: "Build one page.",
    input: { source: "index.html" },
    schema,
    kinds: ["page"],
    checks,
    maxReplans: 4,
    worker: { cwd: "/tmp" },
    decomposer: { cwd: "/tmp" },
  };
}

beforeEach(() => {
  setupDatabase(":memory:");
});

describe("doTask", () => {
  test("plans, executes, merges and checks", async () => {
    const output = await doTask(config(new ScriptedClient("happy")));

    expect(output.blocked).toBe(false);
    expect(output.checksSucceeded).toBe(true);
    expect(output.data).toEqual({ summary: "merged" });
    expect(getTask(output.taskId)?.status).toBe("done");

    const subtasks = listSubtasks(output.taskId);
    expect(subtasks).toHaveLength(1);
    expect(subtasks[0]?.status).toBe("done");
    expect(subtasks[0]?.output).toEqual({ summary: "good" });
  });

  test("blocked subtask replans without blocking the task", async () => {
    const client = new ScriptedClient("replan");
    const output = await doTask(config(client));

    expect(output.blocked).toBe(false);
    expect(output.checksSucceeded).toBe(true);
    expect(getTask(output.taskId)?.status).toBe("done");

    const subtasks = listSubtasks(output.taskId);
    expect(subtasks.map((subtask) => subtask.status)).toEqual([
      "cancelled",
      "done",
    ]);
    expect(subtasks[1]?.title).toBe("Replacement");
  });

  test("kind-scoped subtask check failure is replanned", async () => {
    const client = new ScriptedClient("check-fail");
    const check: TaskCheck = {
      id: "summary-good",
      scope: "subtask",
      kinds: ["page"],
      run: ({ output }) => ({
        passed: (output as { summary?: string } | undefined)?.summary === "good",
        details: "summary must be good",
      }),
    };

    const output = await doTask(config(client, [check, passingTaskCheck]));

    expect(output.blocked).toBe(false);
    expect(output.checksSucceeded).toBe(true);

    const subtasks = listSubtasks(output.taskId);
    expect(subtasks[0]?.status).toBe("cancelled");
    expect(subtasks[0]?.error).toContain("summary-good");
    expect(subtasks[1]?.status).toBe("done");
    expect(subtasks[1]?.output).toEqual({ summary: "good" });
  });

  test("replan can explicitly block the whole task", async () => {
    const output = await doTask(config(new ScriptedClient("block-task")));

    expect(output.blocked).toBe(true);
    expect(output.blockedReason).toContain("no usable content");
    expect(getTask(output.taskId)?.status).toBe("blocked");
    expect(output.data).toEqual({ source: "index.html" });
  });

  test("task runner applies generic defaults", async () => {
    const run = createTaskRunner(new ScriptedClient("happy"), {
      cwd: "/tmp",
      maxSubtasks: 4,
      inputMaxChars: 4000,
    });

    const output = await run({
      prompt: "Build one page.",
      input: { source: "index.html" },
      schema,
      kinds: ["page"],
      checks: [passingTaskCheck],
      worker: {},
    });

    expect(output.checksSucceeded).toBe(true);
    expect(getTask(output.taskId)?.status).toBe("done");
  });
});
