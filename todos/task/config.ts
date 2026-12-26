import type { AnyTool, ChatClient } from "../../shared/agent/core/types";
import type { MiddlewareSet } from "../../shared/agent/codeact/middleware";
import { WorkspaceStore } from "../../shared/agent/workspace/store";
import type { SubtasksRow, TasksRow } from "../types";

export type AgentOptions = {
  cwd?: string;
  systemPromptAppend?: string;
  tools?: AnyTool[];
  maxSteps?: number;
  temperature?: number;
  maxTokens?: number;
};

export type CheckOutcome = {
  passed: boolean;
  details?: string;
};

export type TaskCheckContext = {
  task: TasksRow;
  subtask?: SubtasksRow;
  data: unknown;
  output?: unknown;
  cwd: string;
};

export type TaskCheck = {
  id: string;
  scope: "task" | "subtask";
  /** For subtask checks: run only for these subtask kinds. Empty means all. */
  kinds?: string[];
  run: (
    context: TaskCheckContext,
  ) => CheckOutcome | Promise<CheckOutcome>;
};

export type CheckResult = {
  checkId: string;
  scope: "task" | "subtask";
  passed: boolean;
  details?: string;
};

export type TaskConfig = {
  client: ChatClient;
  prompt: string;
  input?: unknown;
  /** TS schema for the merged task data. */
  schema: string;
  cwd?: string;
  /** Optional project this task belongs to (for grouped data accumulation). */
  projectId?: string;
  /** Label used for workspace.tasks.{label}. Defaults to the task's projectId or "task". */
  taskLabel?: string;
  /** Workspace paths the decomposer should pay particular attention to when planning. Decomposer-only; workers never see this. */
  importantDataHint?: Array<{ path: string; note: string }>;
  /** Shared workspace store for cross-task data. */
  workspace?: WorkspaceStore;
  worker?: AgentOptions;
  /** Middleware for the code-act worker agent (block-level and tool-level). */
  workerMiddlewares?: MiddlewareSet;
  decomposer?: AgentOptions;
  merger?: AgentOptions;
  checks?: TaskCheck[];
  /** Allowed subtask kinds. The validator rejects anything else. */
  kinds?: string[];
  maxSubtasks?: number;
  maxReplans?: number;
  replanEvery?: number;
  inputMaxChars?: number;
  /** Number of times a worker retries after a recoverable error before failing. */
  maxWorkerRetries?: number;
};

export type ResolvedTaskConfig = TaskConfig & {
  cwd: string;
  worker: AgentOptions;
  decomposer: AgentOptions;
  merger: AgentOptions;
  checks: TaskCheck[];
  maxSubtasks: number;
  maxReplans: number;
  replanEvery: number;
  inputMaxChars: number;
  maxWorkerRetries: number;
  taskLabel: string;
};

export type TaskSpec = Omit<TaskConfig, "client">;

export type TaskRunnerDefaults = Partial<
  Omit<TaskConfig, "client" | "prompt" | "schema">
>;

export function resolveTaskConfig(config: TaskConfig): ResolvedTaskConfig {
  return {
    ...config,
    cwd: config.cwd ?? config.worker?.cwd ?? process.cwd(),
    worker: config.worker ?? {},
    decomposer: config.decomposer ?? {},
    merger: config.merger ?? {},
    checks: config.checks ?? [],
    maxSubtasks: config.maxSubtasks ?? 40,
    maxReplans: config.maxReplans ?? 6,
    replanEvery: config.replanEvery ?? 6,
    inputMaxChars: config.inputMaxChars ?? 20_000,
    maxWorkerRetries: config.maxWorkerRetries ?? 2,
    taskLabel: config.taskLabel ?? config.projectId ?? "task",
  };
}

export type TaskOutput = {
  taskId: string;
  data: unknown;
  checks: CheckResult[];
  checksSucceeded: boolean;
  blocked: boolean;
  blockedReason?: string;
  validation: unknown;
};