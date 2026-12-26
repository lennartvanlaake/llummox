import { beforeEach, describe, expect, test } from "bun:test";
import type {
  ChatClient,
  ChatCompletionResponse,
  ChatMessage,
  ChatOptions,
} from "../../shared/agent/core/types";
import { getTask, listSubtasks, listTasks } from "../crud";
import { setupDatabase } from "../db";
import { doTask, createTaskRunner, type TaskCheck } from "./run";
import { WorkspaceStore } from "../../shared/agent/workspace/store";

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

type Mode =
  | "happy"
  | "replan"
  | "check-fail"
  | "block-task"
  | "bad-workspace";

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

    // Structured output calls (merger, plan review)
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

    // Worker call (CodeAct) — detect by worker prompt pattern
    if (body.includes("Report your structured result")) {
      if (
        this.mode === "bad-workspace" &&
        body.includes("PRIOR ERROR: Setup error")
      ) {
        return response(
          '```js\nawait reportFailure("Workspace path is unavailable.");\n```',
        );
      }
      const index = this.workerCalls++;
      if (
        index === 0 &&
        this.mode !== "happy" &&
        this.mode !== "check-fail" &&
        this.mode !== "bad-workspace"
      ) {
        return response(
          '```js\nawait reportFailure("This subtask does not match the source.");\n```',
        );
      }
      if (index === 0 && this.mode === "check-fail") {
        return response(
          '```js\nawait reportResult({ summary: "bad" });\n```',
        );
      }
      return response(
        '```js\nawait reportResult({ summary: "good" });\n```',
      );
    }

    // Decomposer call (ReAct) — detect by tools or prompt pattern
    if (
      toolNames.includes("Create subtask") ||
      body.includes("Create an ordered plan") ||
      body.includes("Replan this task") ||
      body.includes("Your plan failed") ||
      body.includes("Your replan failed")
    ) {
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
            dataTemplate: "Source file: index.html",
          }),
        ]);
      }

      if (!hasToolResult) {
        const badWorkspace =
          this.mode === "bad-workspace"
            ? { workspace: "tasks.missing.output" }
            : {};
        return response("", [
          call("Create subtask", {
            title: "First",
            description: "Do the first unit of work.",
            kind: "page",
            input: { source: "index.html" },
            reportSchema: subtaskSchema,
            dataTemplate: "Source file: index.html",
            ...badWorkspace,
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

function config(
  client: ChatClient,
  checks: TaskCheck[] = [passingTaskCheck],
  extra?: { workspace?: WorkspaceStore; taskLabel?: string },
) {
  return {
    client,
    cwd: "/tmp",
    prompt: "Build one page.",
    input: { source: "index.html" },
    schema,
    kinds: ["page"],
    checks,
    maxReplans: 4,
    taskLabel: extra?.taskLabel ?? "test",
    workspace: extra?.workspace,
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
    expect(output.data).toEqual({ source: "index.html", _stepLabel: "test" });
  });

  test("bad workspace data access is fed back and replanned, not a hard stop", async () => {
    const workspace = new WorkspaceStore({ source: "index.html" });
    const output = await doTask(
      config(new ScriptedClient("bad-workspace"), [passingTaskCheck], {
        workspace,
      }),
    );

    expect(output.blocked).toBe(false);
    expect(output.checksSucceeded).toBe(true);
    expect(getTask(output.taskId)?.status).toBe("done");

    const subtasks = listSubtasks(output.taskId);
    expect(subtasks.length).toBeGreaterThanOrEqual(2);
    expect(subtasks[0]?.error).toContain("Workspace path is unavailable");
    expect(subtasks.at(-1)?.status).toBe("done");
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

  test("workspace task record is populated after completion", async () => {
    const workspace = new WorkspaceStore({ source: "index.html" });
    const output = await doTask(
      config(new ScriptedClient("happy"), [passingTaskCheck], { workspace }),
    );

    expect(output.checksSucceeded).toBe(true);

    const tasks = workspace.getRoot().tasks as Record<string, any>;
    expect(tasks.test).toBeDefined();
    expect(tasks.test.output).toBeDefined();
    expect(tasks.test.output.summary).toBe("merged");
    expect(tasks.test.subtasks).toHaveLength(1);
    expect(tasks.test.subtasks[0].title).toBe("First");
    expect(tasks.test.subtasks[0].output).toEqual({ summary: "good" });
    expect(tasks.test.summary).toBeTruthy();
  });

  test("workspace with scoped subtask paths", async () => {
    const workspace = new WorkspaceStore({ source: "index.html" });

    // ScriptedClient always creates subtasks without workspace field,
    // so this verifies the store is plumbed through without errors
    const output = await doTask(
      config(new ScriptedClient("happy"), [passingTaskCheck], { workspace }),
    );

    expect(output.checksSucceeded).toBe(true);

    // Workspace should have the task record
    const tasks = workspace.getRoot().tasks as Record<string, any>;
    expect(tasks.test).toBeDefined();
    expect(tasks.test.output).toEqual({ summary: "merged" });
  });
});
