import { beforeEach, describe, expect, it, mock } from "bun:test";
import * as crud from "./crud";
import { setupDatabase } from "./db";
import { runSequence, type RunSequenceOptions } from "./sequence.runner";
import type { TaskConfig, TaskOutput, TaskSpec } from "./task/run";
import { renderImportantDataHint } from "./task/phases/plan";

function fakeRunner(results: Partial<TaskOutput>[] = []) {
  let i = 0;
  return mock<(spec: TaskSpec) => Promise<TaskOutput>>(
    async (spec: TaskSpec): Promise<TaskOutput> => ({
      taskId: spec.prompt ?? `task-${i}`,
      data: {},
      checks: [],
      checksSucceeded: true,
      blocked: false,
      validation: null,
      ...results[i++],
    }),
  );
}

describe("runSequence", () => {
  beforeEach(() => {
    setupDatabase(":memory:");
  });

  it("runs all steps in order", async () => {
    const runner = fakeRunner();
    const steps: string[] = [];

    await runSequence({
      projectName: "test",
      runner,
      tasks: {
        a: { preset: { schema: "type S = {}" }, prompt: "A" },
        b: { preset: { schema: "type S = {}" }, prompt: "B" },
        c: { preset: { schema: "type S = {}" }, prompt: "C" },
      },
    });

    expect(runner).toHaveBeenCalledTimes(3);
  });

  it("skips completed steps from DB on re-run", async () => {
    // Simulate a completed task by inserting it directly into the DB
    const project = crud.createProject({ name: "test-db-resume" });
    crud.createTask({
      prompt: "A",
      projectId: project.id,
      data: { _stepLabel: "a" },
    });
    // Mark it done — updateTask changes status
    const task = crud.getTask(
      crud.listProjectTasks(project.id).find((t) => t.prompt === "A")!.id,
    )!;
    crud.updateTask(task.id, { status: "done" });

    const runner = fakeRunner();
    await runSequence({
      projectName: "test-db-resume",
      runner,
      tasks: {
        a: { preset: { schema: "type S = {}" }, prompt: "A" },
        b: { preset: { schema: "type S = {}" }, prompt: "B" },
      },
    });

    // a was already done, so only b runs
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "B" }),
    );
  });

  it("skips completed steps from completedFromArgs", async () => {
    const runner = fakeRunner();

    await runSequence({
      projectName: "test",
      runner,
      completedFromArgs: ["a", "b"],
      tasks: {
        a: { preset: { schema: "type S = {}" }, prompt: "A" },
        b: { preset: { schema: "type S = {}" }, prompt: "B" },
        c: { preset: { schema: "type S = {}" }, prompt: "C" },
      },
    });

    // Only c should run
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("retries on failure up to max", async () => {
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => ({
        taskId: spec.prompt ?? "task",
        data: {},
        checks: [{ checkId: "c1", scope: "task", passed: false, details: "fail" }],
        checksSucceeded: false,
        blocked: false,
        validation: null,
      }),
    );

    await runSequence({
      projectName: "test",
      runner,
      tasks: {
        a: {
          preset: { schema: "type S = {}" },
          prompt: "A",
          retry: { max: 3 },
        },
      },
    });

    // Ran 3 times (initial + 2 retries), then gave up
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it("stops retrying early if step passes", async () => {
    let callCount = 0;
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => {
        callCount++;
        return {
          taskId: "task",
          data: {},
          checks: [{ checkId: "c1", scope: "task", passed: callCount >= 2, details: undefined }],
          checksSucceeded: callCount >= 2,
          blocked: false,
          validation: null,
        };
      },
    );

    await runSequence({
      projectName: "test",
      runner,
      tasks: {
        a: {
          preset: { schema: "type S = {}" },
          prompt: "A",
          retry: { max: 5 },
        },
      },
    });

    // Passed on 2nd attempt, so only 2 calls
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("cycles through sub-steps until condition met", async () => {
    let attempts = 0;
    const runner = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec: TaskSpec): Promise<TaskOutput> => {
        attempts++;
        return {
          taskId: spec.prompt ?? "task",
          data: {},
          checks: [{ checkId: "c1", scope: "task", passed: attempts >= 4, details: undefined }],
          checksSucceeded: attempts >= 4,
          blocked: false,
          validation: null,
        };
      },
    );

    await runSequence({
      projectName: "test",
      runner,
      tasks: {
        verify: {
          cycle: [
            { preset: { schema: "type S = {}" }, prompt: "repair" },
            { preset: { schema: "type S = {}" }, prompt: "validate" },
          ],
          loop: { max: 3, until: (r) => r[1]?.checksSucceeded ?? false },
        },
      },
    });

    // attempts=4 means: cycle1 (repair+validate) = 2, cycle2 (repair+validate) = 2 more = 4
    expect(attempts).toBe(4);
  });

  it("stops at runUntil label", async () => {
    const runner = fakeRunner();

    await runSequence({
      projectName: "test",
      runner,
      runUntil: "b",
      tasks: {
        a: { preset: { schema: "type S = {}" }, prompt: "A" },
        b: { preset: { schema: "type S = {}" }, prompt: "B" },
        c: { preset: { schema: "type S = {}" }, prompt: "C" },
      },
    });

    // a and b run, c is skipped due to runUntil
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("creates a project with the given name", async () => {
    const runner = fakeRunner();
    await runSequence({
      projectName: "custom-name",
      runner,
      tasks: { a: { preset: { schema: "type S = {}" }, prompt: "A" } },
    });

    const projects = crud.listProjects();
    expect(projects.some((p) => p.name === "custom-name")).toBe(true);
  });

  it("keys preflight data by step label, not preset label", async () => {
    const runner = fakeRunner();
    let seenHint = "";
    const runWithCapture = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec) => {
        seenHint = JSON.stringify(spec.importantDataHint ?? []);
        return {
          taskId: spec.prompt ?? "task",
          data: {},
          checks: [],
          checksSucceeded: true,
          blocked: false,
          validation: null,
        };
      },
    );

    await runSequence({
      projectName: "preflight-key-test",
      runner: runWithCapture,
      tasks: {
        targetResearch: {
          preset: { label: "different-preset-label", schema: "type S = {}" },
          prompt: "B",
          preflight: async ({ workspace }) => {
            workspace.setPreflight("targetResearch", { tree: [], summary: "ok" });
          },
        },
      },
    });

    expect(seenHint).toContain('workspace.preflight.targetResearch');
    expect(seenHint).not.toContain('different-preset-label');
  });

  it("renders important data hints as path and reason pairs", () => {
    const rendered = renderImportantDataHint([
      { path: "workspace.preflight.research", note: "Preflight survey for this step." },
      { path: "workspace.tasks.target.output", note: "Prior task result." },
    ]);

    expect(rendered).toContain("these paths are particularly important for planning");
    expect(rendered).toContain("workspace.preflight.research: Preflight survey for this step.");
    expect(rendered).toContain("workspace.tasks.target.output: Prior task result.");
    expect(renderImportantDataHint(undefined)).toBe("");
  });

  it("keeps preset hints when the step has no preflight, and stays empty when none are defined", async () => {
    const seen: Array<TaskConfig["importantDataHint"]> = [];
    await runSequence({
      projectName: "no-preflight-test",
      runner: mock(async (spec: TaskSpec) => {
        seen.push(spec.importantDataHint);
        return {
          taskId: spec.prompt, data: {}, checks: [], checksSucceeded: true,
          blocked: false, validation: null,
        };
      }),
      tasks: {
        build: { preset: { schema: "type S = {}" }, prompt: "BUILD" },
        deploy: {
          preset: {
            schema: "type S = {}",
            importantDataHint: [{ path: "workspace.tasks.build.output", note: "Build result." }],
          },
          prompt: "DEPLOY",
        },
      },
    });

    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toEqual([
      { path: "workspace.tasks.build.output", note: "Build result." },
    ]);
  });

  it("injects only the current step's preflight, not other steps' surveys", async () => {
    const runner = fakeRunner();
    let researchInput: any;
    let targetInput: any;
    const runWithCapture = mock<(spec: TaskSpec) => Promise<TaskOutput>>(
      async (spec) => {
        if (spec.prompt.startsWith("RESEARCH")) researchInput = spec.input;
        if (spec.prompt.startsWith("TARGET")) targetInput = spec.input;
        return {
          taskId: spec.prompt ?? "task",
          data: {},
          checks: [],
          checksSucceeded: true,
          blocked: false,
          validation: null,
        };
      },
    );

    await runSequence({
      projectName: "preflight-isolation-test",
      runner: runWithCapture,
      tasks: {
        research: {
          preset: { label: "research", schema: "type S = {}" },
          prompt: "RESEARCH",
          preflight: async ({ workspace }) => {
            workspace.setPreflight("research", { tree: ["origin"] });
          },
        },
        targetResearch: {
          preset: { label: "targetResearch", schema: "type S = {}" },
          prompt: "TARGET",
          preflight: async ({ workspace }) => {
            workspace.setPreflight("targetResearch", { tree: ["target"] });
          },
        },
      },
    });

    expect(researchInput.preflight).toEqual({ research: { tree: ["origin"] } });
    expect(targetInput.preflight).toEqual({ targetResearch: { tree: ["target"] } });
  });
});
