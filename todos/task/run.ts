import { TaskStatus } from "../constants";
import {
  createTask,
  getNextSubtask,
  getTask,
  listSubtasks,
  markTaskBlocked,
  updateTask,
} from "../crud";
import { executeSubtask } from "./phases/execute";
import { mergeTaskData, finalizeTaskOutput } from "./phases/merge";
import { planInitialTask, replanTask } from "./phases/plan";
import { runTaskChecks } from "./phases/checks";
import { resolveTaskConfig } from "./config";
import { logger } from "../../shared/utils";
import { trace, taskOutput } from "./utils";

export type { TaskCheck, TaskCheckContext, CheckOutcome, CheckResult } from "./config";
export type { AgentOptions, TaskConfig, TaskSpec, TaskRunnerDefaults, TaskOutput } from "./config";

export function createTaskRunner(
  client: import("./config").TaskConfig["client"],
  defaults: import("./config").TaskRunnerDefaults = {},
) {
  return (spec: import("./config").TaskSpec) =>
    doTask({
      ...defaults,
      ...spec,
      client,
      worker: { ...defaults.worker, ...spec.worker },
      decomposer: { ...defaults.decomposer, ...spec.decomposer },
      merger: { ...defaults.merger, ...spec.merger },
      checks: spec.checks ?? defaults.checks,
    });
}

export async function doTask(
  inputConfig: import("./config").TaskConfig,
): Promise<import("./config").TaskOutput> {
  const config = resolveTaskConfig(inputConfig);
  const sessionId = crypto.randomUUID();
  const task = createTask({
    prompt: config.prompt,
    data: { ...(config.input ?? {}), _stepLabel: config.taskLabel },
    projectId: config.projectId ?? null,
  });
  updateTask(task.id, { status: TaskStatus["in-progress"] });

  // Initialize workspace task record
  if (config.workspace) {
    config.workspace.initTask(config.taskLabel);
  }

  try {
    trace(config.client, sessionId, "plan", { taskId: task.id });
    if (!(await planInitialTask(task, config))) {
      return taskOutput(task.id);
    }

    let doneSinceReplan = 0;
    let replans = 0;

    while (true) {
      const next = getNextSubtask(task.id);
      if (!next) break;

      trace(config.client, sessionId, "execute", { taskId: task.id, subtaskId: next.id });
      await executeSubtask(task, next, config);
      doneSinceReplan++;

      const failed = listSubtasks(task.id).find(
        (subtask) =>
          subtask.status === "failed" || subtask.status === "blocked",
      );

      if (failed) {
        if (replans >= (config.maxReplans ?? 6)) {
          markTaskBlocked(
            task.id,
            `Replan budget exhausted after ${failed.title}: ${failed.error ?? "no reason"}`,
          );
          break;
        }
        trace(config.client, sessionId, "plan", { taskId: task.id });
        const ok = await replanTask(task, config, failed);
        replans++;
        doneSinceReplan = 0;
        if (!ok) break;
        continue;
      }

      if (
        config.replanEvery &&
        doneSinceReplan >= config.replanEvery &&
        getNextSubtask(task.id)
      ) {
        if (replans >= (config.maxReplans ?? 6)) {
          markTaskBlocked(task.id, "Replan budget exhausted.");
          break;
        }
        trace(config.client, sessionId, "plan", { taskId: task.id });
        const ok = await replanTask(task, config);
        replans++;
        doneSinceReplan = 0;
        if (!ok) break;
      }
    }

    const current = getTask(task.id)!;
    if (current.status !== "blocked") {
      trace(config.client, sessionId, "merge", { taskId: task.id });
      await mergeTaskData(current, config);
    }

    const afterMerge = getTask(task.id)!;
    if (afterMerge.status !== "blocked") {
      trace(config.client, sessionId, "check", { taskId: task.id });
      await runTaskChecks(afterMerge, config);
    }

    if (afterMerge.status !== "blocked") {
      updateTask(task.id, { status: TaskStatus.done });
    }

    await finalizeTaskOutput(afterMerge, config);
    return taskOutput(task.id);
  } catch (error) {
    logger.error(
      `[doTask] UNEXPECTED ERROR — task ${task.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
    if (error instanceof Error && error.stack) {
      logger.error(error.stack);
    }
    markTaskBlocked(
      task.id,
      error instanceof Error ? error.message : String(error),
    );
    return taskOutput(task.id);
  }
}