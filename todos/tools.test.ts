import { beforeAll, describe, expect, test } from "bun:test";
import { setupDatabase } from "./db";
import { createTask, createSubtask, getSubtask, getTask, listSubtasks } from "./crud";
import { invokeTool } from "../shared/testing";
import {
  renderDecomposerTools,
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
      input: '{ "path": "index.html" }',
      inputSchema: "declare const data: { path: string }",
      reportSchema: resultOnly,
    });
    expect(res.result.isError).toBe(false);

    const rows = listSubtasks(task.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "proposed",
      kind: "page-analysis",
      input: '{ "path": "index.html" }',
      inputSchema: "declare const data: { path: string }",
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
    const subtask = createSubtask({
      taskId: task.id,
      title: "Write agenda",
      description: "Draft the meeting agenda",
    });

    const worker = renderTodoWorkerTools(subtask.id, resultOnly);
    const res = await invokeTool(worker.workerResultTool, { result: "done" });
    expect(res.result.isError).toBe(false);
    expect(res.text).toBe("ok");

    const after = getSubtask(subtask.id)!;
    expect(after.status).toBe("done");
    expect(after.output).toEqual({ result: "done" });
  });

  test("worker result parses JSON strings for backward compatibility", async () => {
    const task = await createTask({ prompt: "T" });
    const subtask = createSubtask({
      taskId: task.id,
      title: "Write agenda",
      description: "Draft the meeting agenda",
    });

    const worker = renderTodoWorkerTools(subtask.id, resultOnly);
    const res = await invokeTool(worker.workerResultTool, '{"result":"from-json"}');
    expect(res.result.isError).toBe(false);

    const after = getSubtask(subtask.id)!;
    expect(after.status).toBe("done");
    expect(after.output).toEqual({ result: "from-json" });
  });

  test("worker result errors on a missing subtask", async () => {
    const worker = renderTodoWorkerTools("ghost", resultOnly);
    const res = await invokeTool(worker.workerResultTool, { result: "x" });

    expect(res.result.isError).toBe(true);
    expect(res.result.content).toContain("ghost");
  });

  test("reportResult tool uses jsName and Type.Any schema", () => {
    const worker = renderTodoWorkerTools("any-id", resultOnly);
    expect(worker.workerResultTool.jsName).toBe("reportResult");
    expect(JSON.parse(JSON.stringify(worker.workerResultTool.parameters))).toEqual({});
  });
});
