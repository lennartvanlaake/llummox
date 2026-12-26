import type { CheckResult } from "./config";
import type { TraceCtx, ChatClient } from "../../shared/agent/core/types";
import { resolvePath, type WorkspaceStore } from "../../shared/agent/workspace/store";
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

const REF_RE = /\$\{workspace\.([^}]+)\}/g;
const SENTINEL_PREFIX = "__llummox_ref_";

/**
 * Extract declared top-level keys from a TS declaration string such as
 * `declare const data: { city: string; count: number }`.
 */
export function declaredInputKeys(declaration: string | null): string[] {
  if (!declaration) return [];
  const match = declaration.match(/(?:declare\s+const\s+\w+\s*[:=]|\btype\s+\w+\s*=)\s*\{([\s\S]*)\}/);
  if (!match) return [];
  const body = match[1]!;
  const keys: string[] = [];
  for (const part of body.split(/[;\n]/)) {
    const key = part.trim().match(/^([A-Za-z_$][\w$]*)\??\s*:/);
    if (key) keys.push(key[1]!);
  }
  return keys;
}

/**
 * Parse a subtask's input object literal (JSON syntax) and resolve every
 * `${workspace...}` reference against the live workspace. Values are literal
 * JSON or workspace references — no JS evaluation.
 */
export function resolveInput(
  source: string | null,
  workspace: WorkspaceStore | undefined,
): Record<string, unknown> {
  if (!source || !source.trim()) return {};
  const refs: string[] = [];
  const jsonSource = source.replace(REF_RE, (_match, rawPath: string) => {
    const token = `${SENTINEL_PREFIX}${refs.length}__`;
    refs.push(rawPath.trim());
    return token;
  });

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSource);
  } catch (error) {
    throw new Error(`Invalid input object: ${errorText(error)}`);
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Input must be an object literal.");
  }

  const root = workspace?.getRoot();
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value === "string" && value.startsWith(SENTINEL_PREFIX)) {
      const index = Number(value.slice(SENTINEL_PREFIX.length, -2));
      const path = refs[index]!;
      if (!root) throw new Error(`Workspace unavailable for reference "${path}".`);
      const { target } = resolvePath(root, path);
      result[key] = structuredClone(target ?? null);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/** Extract top-level keys from an input literal without resolving references. */
export function parseInputKeys(source: string): string[] {
  if (!source.trim()) return [];
  const jsonSource = source.replace(REF_RE, () => "ref");
  const parsed = JSON.parse(jsonSource);
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Input must be an object literal.");
  }
  return Object.keys(parsed as Record<string, unknown>);
}

/** Validate that input keys match the declared type keys (when both present). */
export function validateInputKeys(
  input: Record<string, unknown>,
  declaration: string | null,
): void {
  const declared = declaredInputKeys(declaration);
  if (declared.length === 0) return;
  const actual = Object.keys(input);
  const missing = declared.filter((key) => !actual.includes(key));
  const extra = actual.filter((key) => !declared.includes(key));
  if (missing.length || extra.length) {
    throw new Error(
      `Input keys do not match declaration. Missing: [${missing.join(", ")}]. Extra: [${extra.join(", ")}].`,
    );
  }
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
    inputSchema: subtask.inputSchema,
    output: subtask.output,
    error: subtask.error,
    attempts: subtask.attempts,
  };
}

export function subtasksPrompt(taskId: string) {
  return json(listSubtasks(taskId).map(subtaskSummary), 20000);
}

export function taskOutput(taskId: string): import("./config").TaskOutput {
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