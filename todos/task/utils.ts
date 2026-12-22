import type { CheckResult } from "./config";
import type { TraceCtx, ChatClient } from "../../shared/agent/core/types";
import {
  getTask,
  listSubtasks,
  listTaskChecks,
} from "../crud";
import { TaskStatus } from "../constants";
import type { SubtasksRow, TasksRow } from "../types";

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function truncate(value: string, max: number) {
  return value.length <= max
    ? value
    : `${value.slice(0, max)}\n[truncated ${value.length - max} chars]`;
}

export function json(value: unknown, max = 8000) {
  return truncate(JSON.stringify(value ?? null, null, 2), max);
}

export function subtaskSummary(subtask: SubtasksRow) {
  return {
    id: subtask.id,
    status: subtask.status,
    order: subtask.order,
    title: subtask.title,
    description: subtask.description,
    kind: subtask.kind,
    input: subtask.input,
    output: subtask.output,
    error: subtask.error,
    attempts: subtask.attempts,
  };
}

export function subtasksPrompt(taskId: string) {
  return json(listSubtasks(taskId).map(subtaskSummary), 20000);
}

export function taskOutput(taskId: string): import("./task-config").TaskOutput {
  const task = getTask(taskId);
  if (!task) {
    throw new Error(`Task ${taskId} disappeared`);
  }
  const checks: CheckResult[] = listTaskChecks(taskId)
    .filter((row) => row.scope === "task")
    .map((row) => ({
      checkId: row.checkId,
      scope: row.scope,
      passed: row.passed === 1,
      details: row.details ?? undefined,
    }));
  return {
    taskId,
    data: task.data,
    checks,
    checksSucceeded: checks.every((check) => check.passed),
    blocked: task.status === TaskStatus.blocked,
    blockedReason: task.blockedReason ?? undefined,
    validation: task.validation,
  };
}

export function trace(
  client: ChatClient,
  sessionId: string,
  phase: TraceCtx["phase"],
  overrides?: Partial<TraceCtx>,
) {
  client.setTrace?.({
    sessionId,
    phase,
    taskId: overrides?.taskId,
    subtaskId: overrides?.subtaskId,
    projectId: overrides?.projectId,
  });
}