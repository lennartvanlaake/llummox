import { beforeEach, describe, expect, it, mock } from "bun:test";
import * as crud from "./crud";
import { all, setupDatabase } from "./db";
import { runProject } from "./project.runner";
import type { TaskOutput, TaskSpec } from "./doTask";
import type { TaskEventRow } from "./types";

function events() {
  return all<TaskEventRow>("task-events/list.sql");
}

//
// ---- CRUD tests ----
//

describe("project CRUD", () => {
  beforeEach(() => {
    setupDatabase(":memory:");
  });

  it("create -> get -> update -> list -> delete", () => {
    const created = crud.createProject({ name: "website-migration" });
    expect(created.id).toBeTruthy();
    expect(created.name).toBe("website-migration");
    expect(created.data).toEqual({});
    expect(created.status).toBe("active");

    const fetched = crud.getProject(created.id);
    expect(fetched?.name).toBe("website-migration");

    const updated = crud.updateProject(created.id, {
      name: "renamed",
      data: { layouts: [] },
    });
    expect(updated.name).toBe("renamed");
    expect(updated.data).toEqual({ layouts: [] });

    const allProjects = crud.listProjects();
    expect(allProjects.map((p) => p.id)).toContain(created.id);

    expect(crud.deleteProject(created.id)).toBe(true);
    expect(crud.getProject(created.id)).toBeUndefined();
  });

  it("create with schema and data", () => {
    const p = crud.createProject({
      name: "with-schema",
      schema: "type Schema = { layouts: unknown[] }",
      data: { layouts: ["a"] },
    });
    expect(p.schema).toBe("type Schema = { layouts: unknown[] }");
    expect(p.data).toEqual({ layouts: ["a"] });
  });

  it("listProjectTasks returns tasks for the project", () => {
    const p = crud.createProject({ name: "p" });
    const task1 = crud.createTask({ prompt: "T1", projectId: p.id });
    const task2 = crud.createTask({ prompt: "T2", projectId: p.id });
    // task without project
    crud.createTask({ prompt: "orphan" });

    const tasks = crud.listProjectTasks(p.id);
    expect(tasks.map((t) => t.prompt).sort()).toEqual(["T1", "T2"]);
    expect(tasks.every((t) => t.projectId === p.id)).toBe(true);
  });

  it("createTask accepts optional projectId", () => {
    const p = crud.createProject({ name: "p" });
    const task = crud.createTask({ prompt: "T", projectId: p.id });
    expect(task.projectId).toBe(p.id);
  });

  it("updateTask preserves projectId", () => {
    const p = crud.createProject({ name: "p" });
    const task = crud.createTask({ prompt: "T", projectId: p.id });
    const updated = crud.updateTask(task.id, { status: "done" });
    expect(updated.projectId).toBe(p.id);
  });
});

describe("project events", () => {
  beforeEach(() => {
    setupDatabase(":memory:");
  });

  it("records create/update/delete events", () => {
    const p = crud.createProject({ name: "p" });
    expect(events().at(-1)).toMatchObject({
      taskId: p.id,
      type: "project.created",
    });

    crud.updateProject(p.id, { name: "p2" });
    expect(events().at(-1)).toMatchObject({
      taskId: p.id,
      type: "project.updated",
    });

    crud.deleteProject(p.id);
    expect(events().at(-1)).toMatchObject({
      taskId: p.id,
      type: "project.deleted",
    });
  });
});

//
// ---- runProject tests ----
//

function fakeRunner(result: Partial<TaskOutput> = {}) {
  return mock<(spec: TaskSpec) => Promise<TaskOutput>>(
    async (spec: TaskSpec): Promise<TaskOutput> => ({
      taskId: spec.prompt ?? "fake",
      data: result.data ?? {},
      checks: result.checks ?? [],
      checksSucceeded: result.checksSucceeded ?? true,
      blocked: result.blocked ?? false,
      validation: result.validation ?? null,
    }),
  );
}

describe("runProject", () => {
  beforeEach(() => {
    setupDatabase(":memory:");
  });

  it("runs a single task and accumulates data", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = fakeRunner({ data: { layouts: ["nav"] } });

    await runProject(runner, p.id, async function* () {
      yield { prompt: "research", schema: "type Schema = {}" };
    });

    expect(runner).toHaveBeenCalledTimes(1);
    const updated = crud.getProject(p.id);
    expect(updated?.data).toEqual({ layouts: ["nav"] });
  });

  it("merges task output into project data across multiple tasks", async () => {
    const p = crud.createProject({ name: "test" });
    let callCount = 0;
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (_spec: TaskSpec): Promise<TaskOutput> => {
        callCount++;
        if (callCount === 1) return { taskId: "t1", data: { layouts: ["nav"] }, checks: [], checksSucceeded: true, blocked: false, validation: null };
        return { taskId: "t2", data: { pages: ["index"] }, checks: [], checksSucceeded: true, blocked: false, validation: null };
      },
    );

    await runProject(runner, p.id, async function* () {
      yield { prompt: "research", schema: "type Schema = {}" };
      yield { prompt: "build", schema: "type Schema = {}" };
    });

    expect(runner).toHaveBeenCalledTimes(2);
    const updated = crud.getProject(p.id);
    expect(updated?.data).toEqual({ layouts: ["nav"], pages: ["index"] });
  });

  it("injects accumulated project data into each task input", async () => {
    const p = crud.createProject({ name: "test", data: { layouts: ["nav"] } });
    const inputs: unknown[] = [];
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => {
        inputs.push(spec.input);
        return { taskId: spec.prompt ?? "", data: { pages: ["index"] }, checks: [], checksSucceeded: true, blocked: false, validation: null };
      },
    );

    await runProject(runner, p.id, async function* () {
      yield { prompt: "build", schema: "type Schema = {}" };
    });

    expect(inputs[0]).toEqual({ layouts: ["nav"] });
  });

  it("spec.input overrides project data", async () => {
    const p = crud.createProject({ name: "test", data: { layouts: ["nav"], pages: ["old"] } });
    const inputs: unknown[] = [];
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => {
        inputs.push(spec.input);
        return { taskId: "t", data: {}, checks: [], checksSucceeded: true, blocked: false, validation: null };
      },
    );

    await runProject(runner, p.id, async function* () {
      yield { prompt: "build", schema: "type Schema = {}", input: { pages: ["new"] } };
    });

    expect(inputs[0]).toEqual({ layouts: ["nav"], pages: ["new"] });
  });

  it("stops early if generator returns without yielding all tasks", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => ({
        taskId: spec.prompt ?? "",
        data: {},
        checks: [],
        checksSucceeded: true,
        blocked: false,
        validation: null,
      }),
    );

    await runProject(runner, p.id, async function* () {
      yield { prompt: "task1", schema: "type Schema = {}" };
      return; // stop before task2
    });

    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("exposes TaskOutput via yield return value", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = fakeRunner({ data: { result: "ok" } });
    const outputs: TaskOutput[] = [];

    await runProject(runner, p.id, async function* () {
      const out = yield { prompt: "research", schema: "type Schema = {}" };
      outputs.push(out);
    });

    expect(outputs).toHaveLength(1);
    expect(outputs[0].data).toEqual({ result: "ok" });
  });

  it("throws if project does not exist", async () => {
    const runner = fakeRunner();
    await expect(
      runProject(runner, "nonexistent", async function* () {
        yield { prompt: "x", schema: "type Schema = {}" };
      }),
    ).rejects.toThrow("nonexistent");
  });

  it("passes projectId to each task spec", async () => {
    const p = crud.createProject({ name: "test" });
    const specs: TaskSpec[] = [];
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => {
        specs.push(spec);
        return { taskId: "t", data: {}, checks: [], checksSucceeded: true, blocked: false, validation: null };
      },
    );

    await runProject(runner, p.id, async function* () {
      yield { prompt: "research", schema: "type Schema = {}" };
      yield { prompt: "build", schema: "type Schema = {}" };
    });

    expect(specs[0].projectId).toBe(p.id);
    expect(specs[1].projectId).toBe(p.id);
  });

  it("onTaskComplete callback stops sequence when returning true", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec) => ({
        taskId: spec.prompt ?? "",
        data: { step: spec.prompt === "task1" ? 1 : 2 },
        checks: [],
        checksSucceeded: true,
        blocked: false,
        validation: null,
      }),
    );

    await runProject(runner, p.id, async function* () {
      yield { prompt: "task1", schema: "type Schema = {}" };
      yield { prompt: "task2", schema: "type Schema = {}" };
      yield { prompt: "task3", schema: "type Schema = {}" };
    }, (output) => {
      return output.taskId === "task1";
    });

    // Only first task ran; project data has step 1
    expect(runner).toHaveBeenCalledTimes(1);
    const updated = crud.getProject(p.id);
    expect(updated?.data).toEqual({ step: 1 });
  });

  it("onTaskComplete callback lets sequence continue when returning false", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = fakeRunner({ data: {} });

    await runProject(runner, p.id, async function* () {
      yield { prompt: "task1", schema: "type Schema = {}" };
      yield { prompt: "task2", schema: "type Schema = {}" };
    }, () => false);

    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("onTaskComplete receives correct TaskOutput", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = fakeRunner({ data: { value: 42 } });
    const received: TaskOutput[] = [];

    await runProject(runner, p.id, async function* () {
      yield { prompt: "task1", schema: "type Schema = {}" };
    }, (output) => {
      received.push(output);
      return false;
    });

    expect(received).toHaveLength(1);
    expect(received[0].data).toEqual({ value: 42 });
  });

  it("reads current ctx.data from inside the generator body", async () => {
    const p = crud.createProject({ name: "test" });
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => ({
        taskId: spec.prompt ?? "",
        data: spec.prompt === "research" ? { layouts: ["nav"] } : { pages: ["index"] },
        checks: [],
        checksSucceeded: true,
        blocked: false,
        validation: null,
      }),
    );
    const contextSnapshots: unknown[] = [];

    await runProject(runner, p.id, async function* (ctx) {
      contextSnapshots.push(ctx.data);
      yield { prompt: "research", schema: "type Schema = {}" };
      contextSnapshots.push(ctx.data);
      yield { prompt: "build", schema: "type Schema = {}" };
      contextSnapshots.push(ctx.data);
    });

    expect(contextSnapshots).toEqual([
      {},            // before research
      { layouts: ["nav"] },  // after research
      { layouts: ["nav"], pages: ["index"] }, // after build
    ]);
  });
});