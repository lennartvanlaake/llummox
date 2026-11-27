import { beforeAll, describe, expect, test } from "bun:test";
import { setupDatabase } from "./db";
import { createTask, getSubtask, getTask, listSubtasks } from "./crud";
import { invokeTool } from "../shared/testing";
import {
  renderDecomposerTools,
  renderTodoManagerTools,
  renderTodoWorkerTools,
} from "./tools";

const ts = String.raw;
const resultOnly = ts`
  type Schema = {
    result: string
  }
`;

beforeAll(() => {
  setupDatabase(":memory:");
});

describe("todo manager tools", () => {
  test("update_task updates status and notes", async () => {
    const task = await createTask({ prompt: "T" });
    const tools = renderTodoManagerTools(task.id, resultOnly);

    const res = await invokeTool(tools.updateTaskTool, {
      status: "done",
      notes: "needs design review",
    });
    expect(res.result.isError).toBe(false);

    const fetched = getTask(task.id)!;
    expect(fetched.prompt).toBe("T");
    expect(fetched.status).toBe("done");
    expect(fetched.notes).toBe("needs design review");
  });

  test("update_task clears notes given empty string", async () => {
    const task = await createTask({ prompt: "T", notes: "x" });
    const tools = renderTodoManagerTools(task.id, resultOnly);

    const res = await invokeTool(tools.updateTaskTool, { notes: "" });
    expect(res.result.isError).toBe(false);
    expect(getTask(task.id)!.notes).toBe("");
  });

  test("get_task_data returns the full data object", async () => {
    const task = await createTask({
      prompt: "T",
      data: { a: 1, b: 2 },
    });
    const tools = renderTodoManagerTools(task.id, resultOnly);

    const res = await invokeTool(tools.getTaskData, {});
    expect(res.result.isError).toBe(false);
    expect(res.text).toContain("1");
    expect(res.text).toContain("2");
  });

  test("get_task_data applies a jq-style filter", async () => {
    const task = await createTask({
      prompt: "T",
      data: { a: { b: "c" } },
    });
    const tools = renderTodoManagerTools(task.id, resultOnly);

    const res = await invokeTool(tools.getTaskData, {
      filter: ".a",
    });
    expect(res.result.isError).toBe(false);
    expect(res.text).toContain("c");
  });
});

describe("decomposer tools", () => {
  test("creates proposed subtasks with input, kind and schema", async () => {
    const task = await createTask({ prompt: "T" });
    const tools = renderDecomposerTools(task.id, {
      kinds: ["page-analysis"],
    });

    const res = await invokeTool(tools.createSubtaskTool, {
      title: "Inspect home",
      description: "Read index.html and report title and navigation.",
      kind: "page-analysis",
      input: { path: "index.html" },
      reportSchema: resultOnly,
    });
    expect(res.result.isError).toBe(false);

    const rows = listSubtasks(task.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "proposed",
      kind: "page-analysis",
      input: { path: "index.html" },
    });
  });

  test("block_task marks the task blocked", async () => {
    const task = await createTask({ prompt: "T" });
    const tools = renderDecomposerTools(task.id);

    const res = await invokeTool(tools.blockTaskTool, {
      reason: "Source is unavailable.",
    });
    expect(res.result.isError).toBe(false);
    expect(getTask(task.id)!.status).toBe("blocked");
    expect(getTask(task.id)!.blockedReason).toBe("Source is unavailable.");
  });
});

describe("todo worker tools", () => {
  test("worker reports structured output", async () => {
    const task = await createTask({ prompt: "T" });
    const manager = renderTodoManagerTools(task.id, resultOnly);

    const made = await invokeTool(manager.createSubtaskTool, {
      title: "Write agenda",
      description: "Draft the meeting agenda",
    });
    expect(made.text).toContain("Created");

    const rows = listSubtasks(task.id);
    const subtaskId = rows.at(-1)!.id;
    expect(rows.at(-1)!.status).toBe("todo");

    const worker = renderTodoWorkerTools(subtaskId, resultOnly);
    const res = await invokeTool(worker.workerResultTool, {
      resultJSON: JSON.stringify({ result: "done" }),
    });
    expect(res.result.isError).toBe(false);
    expect(res.text).toBe("ok");

    const subtask = getSubtask(subtaskId)!;
    expect(subtask.status).toBe("done");
    expect(subtask.output).toEqual({ result: "done" });
  });

  test("worker result errors on a missing subtask", async () => {
    const worker = renderTodoWorkerTools("ghost", resultOnly);
    const res = await invokeTool(worker.workerResultTool, {
      resultJSON: JSON.stringify({ result: "x" }),
    });

    expect(res.result.isError).toBe(true);
    expect(res.result.content).toContain("ghost");
  });
});
