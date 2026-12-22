import { SubtaskStatus } from "../../constants";
import { updateSubtask, recordTaskCheck } from "../../crud";
import type { CheckOutcome, CheckResult, ResolvedTaskConfig, TaskCheck } from "../config";
import type { SubtasksRow, TasksRow } from "../../types";
import { errorText } from "../utils";

export async function recordAndRunCheck(
  task: TasksRow,
  config: ResolvedTaskConfig,
  check: TaskCheck,
  subtask?: SubtasksRow,
): Promise<CheckResult> {
  let outcome: CheckOutcome;
  try {
    outcome = await check.run({
      task,
      subtask,
      data: task.data,
      output: subtask?.output,
      cwd: config.cwd,
    });
  } catch (error) {
    outcome = { passed: false, details: errorText(error) };
  }

  recordTaskCheck({
    taskId: task.id,
    subtaskId: subtask?.id ?? null,
    scope: check.scope,
    checkId: check.id,
    passed: outcome.passed,
    details: outcome.details,
  });

  return {
    checkId: check.id,
    scope: check.scope,
    passed: outcome.passed,
    details: outcome.details,
  };
}

export async function runSubtaskChecks(
  task: TasksRow,
  subtask: SubtasksRow,
  config: ResolvedTaskConfig,
) {
  const checks = (config.checks ?? []).filter(
    (check) =>
      check.scope === "subtask" &&
      (!check.kinds?.length ||
        (subtask.kind != null && check.kinds.includes(subtask.kind))),
  );

  const results: CheckResult[] = [];
  for (const check of checks) {
    results.push(await recordAndRunCheck(task, config, check, subtask));
  }

  const failed = results.filter((check) => !check.passed);
  if (failed.length > 0) {
    const details = failed
      .map((check) => `${check.checkId}: ${check.details ?? "failed"}`)
      .join("\n");
    updateSubtask(subtask.id, {
      status: SubtaskStatus.failed,
      error: details,
    });
  }
}

export async function runTaskChecks(task: TasksRow, config: ResolvedTaskConfig) {
  const checks = (config.checks ?? []).filter(
    (check) => check.scope === "task",
  );
  for (const check of checks) {
    await recordAndRunCheck(task, config, check);
  }
}