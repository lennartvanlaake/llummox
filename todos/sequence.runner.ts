import { createProject, getCompletedSteps, listProjects } from "./crud";
import { runProject } from "./project.runner";
import type { ProjectContext } from "./project.runner";
import { logger } from "../shared/utils";
import type { TaskConfig, TaskOutput, TaskSpec } from "./task/run";
import type { WorkspaceStore } from "../shared/agent/workspace/store";

export type TaskPreset = Omit<TaskSpec, "prompt" | "input"> & { label?: string };

export type PreflightFn = (ctx: {
  projectId: string;
  workspace: WorkspaceStore;
}) => Promise<void>;

type BaseStep = {
  preset: TaskPreset;
  prompt: string;
  input?: unknown;
  preflight?: PreflightFn;
};

export type StepEntry = BaseStep & {
  retry?: { max: number };
};

export type CycleEntry = {
  cycle: BaseStep[];
  loop: { max: number; until: (results: TaskOutput[]) => boolean };
};

export type RunSequenceOptions = {
  projectName: string;
  projectData?: unknown;
  runner: (spec: TaskSpec) => Promise<TaskOutput>;
  completedFromArgs?: string[];
  runUntil?: string;
  tasks: Record<string, StepEntry | CycleEntry>;
};

function checkFailures(output: TaskOutput) {
  return output.checks
    .filter((check) => !check.passed)
    .map((check) => `${check.checkId}: ${check.details ?? "failed"}`)
    .join("\n");
}

async function* yieldStep(
  label: string,
  entry: StepEntry,
  projectId: string,
  workspace: WorkspaceStore,
) {
  const maxAttempts = entry.retry?.max ?? 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (entry.preflight) {
      try {
        await entry.preflight({ projectId, workspace });
      } catch (error) {
        logger.error(`${label} preflight failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const prompt =
      attempt > 1
        ? `${entry.prompt}\n\n[Retry attempt ${attempt}/${maxAttempts}]`
        : entry.prompt;

    // Include only this step's preflight data in its input, so unrelated
    // steps' surveys (e.g. the target template tree) are never mixed in.
    const preflight = workspace.get("preflight") as Record<string, unknown> | undefined;
    const preflightKey = label;
    const hasPreflight = preflight && preflightKey in preflight;
    const input = hasPreflight
      ? {
          ...(entry.input as object | undefined),
          preflight: { [preflightKey]: preflight[preflightKey] },
        }
      : entry.input;

    const importantDataHint: TaskConfig["importantDataHint"] = [
      ...(entry.preset.importantDataHint ?? []),
      ...(hasPreflight
        ? [{
            path: `workspace.preflight.${preflightKey}`,
            note: `Preflight survey for this step; it is also in TASK INPUT under "preflight.${preflightKey}". Do not create subtasks to extract, summarize, or recompute it.`,
          }]
        : []),
    ];

    const output = yield ({
      ...entry.preset,
      taskLabel: entry.preset.taskLabel ?? entry.preset.label ?? label,
      prompt,
      importantDataHint: importantDataHint.length ? importantDataHint : undefined,
      input,
    });

    if (output.blocked) {
      logger.error(`${label} blocked: ${output.blockedReason}`);
      return;
    }

    if (output.checksSucceeded) {
      logger.info(`${label} passed: ${output.taskId}`);
      return;
    }

    if (attempt < maxAttempts) {
      logger.warn(`${label} checks failed, retrying (${attempt}/${maxAttempts})`);
    } else {
      logger.error(`${label} checks failed:\n${checkFailures(output)}`);
    }
  }
}

async function* yieldCycle(
  label: string,
  entry: CycleEntry,
  projectId: string,
  workspace: WorkspaceStore,
) {
  const { cycle, loop } = entry;
  for (let i = 0; i < loop.max; i++) {
    const results: TaskOutput[] = [];
    for (const sub of cycle) {
      const output = yield ({
        ...sub.preset,
        taskLabel: sub.preset.taskLabel ?? sub.preset.label ?? label,
        prompt: sub.prompt,
        input: sub.input,
      });
      results.push(output);

      if (output.blocked) {
        logger.error(`${label} sub-step blocked: ${output.blockedReason}`);
        return;
      }
    }

    if (loop.until(results)) {
      logger.info(`${label} cycle passed`);
      return;
    }

    if (i < loop.max - 1) {
      logger.warn(`${label} cycle condition not met, retrying (${i + 1}/${loop.max})`);
    }
  }

  logger.error(`${label} cycle exhausted`);
}

/**
 * Create and run a named sequence of resumable, retryable, cyclable tasks
 * within a project. Handles checkpoint resume, lifecycle logging, and
 * `runUntil` stopping — keeping the caller free of orchestration boilerplate.
 *
 * Each task's `_stepLabel` is persisted in the DB so completed steps are
 * automatically skipped on re-run.
 *
 * @example
 * ```ts
 * await runSequence({
 *   projectName: "website-migration",
 *   runner: runTask,
 *   completedFromArgs: state.completedTasks,
 *   runUntil: state.runUntil,
 *   tasks: {
 *     research: { preset: researchTask, prompt: "Research..." },
 *     build:    { preset: buildTask,    prompt: "Build..." },
 *     verify:   { cycle: [repairStep, validateStep], loop: { max: 5, until: (r) => r[1].checksSucceeded } },
 *   },
 * });
 * ```
 */
export async function runSequence(options: RunSequenceOptions): Promise<void> {
  const existing = listProjects().find((p) => p.name === options.projectName);
  const project = existing ?? createProject({
    name: options.projectName,
    data: options.projectData,
  });
  if (existing) {
    logger.info(`Resuming project ${project.id}`);
  } else {
    logger.info(`Project created: ${project.id}`);
  }

  const completed = new Set(
    options.completedFromArgs ?? getCompletedSteps(project.id),
  );

  await runProject(options.runner, project.id, async function* (ctx: ProjectContext) {
    for (const [label, entry] of Object.entries(options.tasks)) {
      if (completed.has(label)) {
        logger.info(`Skipping ${label} (resumed from checkpoint)`);
        continue;
      }

      if ("cycle" in entry) {
        yield* yieldCycle(label, entry, project.id, ctx.workspace);
      } else {
        yield* yieldStep(label, entry, project.id, ctx.workspace);
      }

      if (options.runUntil === label) {
        logger.info(`Checkpoint: stopped after ${label}`);
        return;
      }
    }
  });

  logger.info(`Sequence complete: ${project.id}`);
}
