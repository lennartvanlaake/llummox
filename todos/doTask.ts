import { logger } from "../shared/utils";
import { createReActAgent } from "../shared/agent/core/agent";
import { parseTsSchema } from "../shared/agent/core/schema";
import { structured } from "../shared/agent/core/structured";
import { stringEnum, Type } from "../shared/agent/core/tool";
import type { AnyTool, ChatClient, TraceCtx } from "../shared/agent/core/types";
import { createCodeActAgent } from "../shared/agent/codeact/agent";
import { WorkspaceStore } from "../shared/agent/workspace/store";
import { SubtaskStatus, TaskStatus } from "./constants";
import {
  createTask,
  getNextSubtask,
  getSubtask,
  getTask,
  listProposedSubtasks,
  listSubtasks,
  listTaskChecks,
  markTaskBlocked,
  promoteProposedSubtasks,
  recordTaskCheck,
  reopenPendingSubtasks,
  updateSubtask,
  updateTask,
} from "./crud";
import {
  renderDecomposerTools,
  renderTodoWorkerTools,
} from "./tools";
import type { SubtasksRow, TasksRow } from "./types";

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
  /** Shared workspace store for cross-task data. */
  workspace?: WorkspaceStore;
  worker?: AgentOptions;
  decomposer?: AgentOptions;
  merger?: AgentOptions;
  checks?: TaskCheck[];
  /** Allowed subtask kinds. The validator rejects anything else. */
  kinds?: string[];
  maxSubtasks?: number;
  maxReplans?: number;
  replanEvery?: number;
  inputMaxChars?: number;
  workerData?: (data: unknown, subtask: SubtasksRow) => unknown;
};

type ResolvedTaskConfig = TaskConfig & {
  cwd: string;
  worker: AgentOptions;
  decomposer: AgentOptions;
  merger: AgentOptions;
  checks: TaskCheck[];
  maxSubtasks: number;
  maxReplans: number;
  replanEvery: number;
  inputMaxChars: number;
  taskLabel: string;
};

export type TaskSpec = Omit<TaskConfig, "client">;

export type TaskRunnerDefaults = Partial<
  Omit<TaskConfig, "client" | "prompt" | "schema">
>;

function resolveTaskConfig(config: TaskConfig): ResolvedTaskConfig {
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
    taskLabel: config.taskLabel ?? config.projectId ?? "task",
  };
}

export function createTaskRunner(
  client: ChatClient,
  defaults: TaskRunnerDefaults = {},
) {
  return (spec: TaskSpec) =>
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

export type TaskOutput = {
  taskId: string;
  data: unknown;
  checks: CheckResult[];
  checksSucceeded: boolean;
  blocked: boolean;
  blockedReason?: string;
  validation: unknown;
};

type PlanIssue = {
  subtaskId: string;
  severity: "error" | "warning";
  problem: string;
  fix: string;
};

type PlanReview = {
  ok: boolean;
  issues: PlanIssue[];
  missingData: string[];
};

const PlanReviewSchema = Type.Object({
  ok: Type.Boolean(),
  issues: Type.Array(
    Type.Object({
      subtaskId: Type.String({
        description: "Subtask id, or an empty string for a plan-wide issue.",
      }),
      severity: stringEnum(["error", "warning"]),
      problem: Type.String(),
      fix: Type.String(),
    }),
  ),
  missingData: Type.Array(Type.String()),
});

const maxReviewLoops = 5;

const workerSystemPrompt = `You are a worker. Execute exactly one subtask and report structured JSON.
Use only the provided input and task context. Do not do work outside your subtask.
If the subtask cannot be completed, report the blocking issue.`;

const decomposerSystemPrompt = `You are a decomposer. Split one task into small, ordered subtasks.
Your chat output is irrelevant (answer "."), excusively use the provided tools (createSubtask) to create subtasks. Do not do the work yourself.
Every subtask needs a concrete description, a small input JSON object, a kind, and a TS result schema.`;

const mergerSystemPrompt = `You merge the structured outputs of completed subtasks into one JSON object.
Resolve overlaps and inconsistencies. Preserve facts supported by the subtask outputs.
Return only JSON matching the requested schema.`;

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function truncate(value: string, max: number) {
  return value.length <= max
    ? value
    : `${value.slice(0, max)}\n[truncated ${value.length - max} chars]`;
}

function json(value: unknown, max = 8000) {
  return truncate(JSON.stringify(value ?? null, null, 2), max);
}

function dataView(config: ResolvedTaskConfig, data: unknown, subtask: SubtasksRow) {
  return config.workerData ? config.workerData(data, subtask) : data;
}

function subtaskSummary(subtask: SubtasksRow) {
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

function subtasksPrompt(taskId: string) {
  return json(listSubtasks(taskId).map(subtaskSummary), 20000);
}

function outputFromRow(row: ReturnType<typeof listTaskChecks>[number]): CheckResult {
  return {
    checkId: row.checkId,
    scope: row.scope,
    passed: row.passed === 1,
    details: row.details ?? undefined,
  };
}

function taskOutput(taskId: string): TaskOutput {
  const task = getTask(taskId);
  if (!task) {
    throw new Error(`Task ${taskId} disappeared`);
  }
  const checks = listTaskChecks(taskId)
    .filter((row) => row.scope === "task")
    .map(outputFromRow);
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

async function recordAndRunCheck(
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

async function runSubtaskChecks(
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

async function runTaskChecks(task: TasksRow, config: ResolvedTaskConfig) {
  const checks = (config.checks ?? []).filter(
    (check) => check.scope === "task",
  );
  for (const check of checks) {
    await recordAndRunCheck(task, config, check);
  }
}

function createWorker(
  taskId: string,
  subtask: SubtasksRow,
  config: ResolvedTaskConfig,
  workspaceView?: object,
  workspaceScope?: string,
) {
  const workerTools = renderTodoWorkerTools(
    subtask.id,
    subtask.schema ?? undefined,
  );

  const scopeInfo = workspaceScope
    ? `\n\nWORKSPACE: scoped to "${workspaceScope}". Read data via \`workspace.{key}\`. Read-only.`
    : "";

  return createCodeActAgent({
    client: config.client,
    cwd: config.worker.cwd ?? config.cwd,
    tools: [
      workerTools.workerResultTool,
      workerTools.reportBlock,
      ...(config.worker.tools ?? []),
    ],
    systemPrompt: `${workerSystemPrompt}${scopeInfo} ${config.worker.systemPromptAppend ?? ""}`,
    maxSteps: config.worker.maxSteps ?? 14,
    temperature: config.worker.temperature,
    maxTokens: config.worker.maxTokens,
    workspace: workspaceView,
  });
}

async function executeSubtask(
  task: TasksRow,
  subtask: SubtasksRow,
  config: ResolvedTaskConfig,
) {
  updateSubtask(subtask.id, {
    status: SubtaskStatus["in-progress"],
    attempts: subtask.attempts + 1,
    error: null,
  });

  // Create scoped workspace view if the subtask has a workspace path
  let workspaceView: object | undefined;
  let workspaceScope: string | undefined;
  if (subtask.workspace && config.workspace) {
    workspaceScope = Array.isArray(subtask.workspace)
      ? subtask.workspace.join(", ")
      : subtask.workspace;
    workspaceView = config.workspace.createScope(subtask.workspace);
  }

  const view = dataView(config, task.data, subtask);
  const prompt = `TASK CONTEXT ONLY: ${task.prompt}

SUBTASK: ${subtask.title}
DESCRIPTION: ${subtask.description}
KIND: ${subtask.kind ?? "none"}
INPUT: ${json(subtask.input)}
TASK DATA VIEW: ${json(view)}
ATTEMPT: ${subtask.attempts + 1}
${subtask.error ? `PRIOR ERROR: ${subtask.error}` : ""}

Report your structured result with the result tool. If the subtask is wrong or impossible, report a blocking issue.`;

  try {
    await createWorker(
      task.id,
      subtask,
      config,
      workspaceView,
      workspaceScope,
    ).prompt(prompt);
  } catch (error) {
    updateSubtask(subtask.id, {
      status: SubtaskStatus.failed,
      error: errorText(error),
    });
    return;
  }

  const after = getSubtask(subtask.id);
  if (!after) return;

  if (after.status === SubtaskStatus["in-progress"]) {
    updateSubtask(subtask.id, {
      status: SubtaskStatus.failed,
      error: "Worker ended without reporting a result or blocker.",
    });
    return;
  }

  if (after.status === SubtaskStatus.done) {
    await runSubtaskChecks(task, after, config);

    // Push completed subtask to workspace task record
    if (config.workspace) {
      config.workspace.pushSubtask(config.taskLabel, {
        id: after.id,
        title: after.title,
        kind: after.kind ?? "",
        output: after.output,
        error: after.error ?? undefined,
      });
    }
  }
}

function mechanicalIssues(
  taskId: string,
  config: ResolvedTaskConfig,
  requireProposed: boolean,
): PlanIssue[] {
  const all = listSubtasks(taskId);
  const proposed = all.filter(
    (subtask) => subtask.status === SubtaskStatus.proposed,
  );
  const issues: PlanIssue[] = [];
  const maxInput = config.inputMaxChars ?? 20_000;

  if (requireProposed && proposed.length === 0) {
    issues.push({
      subtaskId: "",
      severity: "error",
      problem: "The plan has no proposed subtasks.",
      fix: "Create at least one proposed subtask.",
    });
  }

  if (config.maxSubtasks && all.length > config.maxSubtasks) {
    issues.push({
      subtaskId: "",
      severity: "error",
      problem: `The plan has ${all.length} subtasks; max is ${config.maxSubtasks}.`,
      fix: "Merge or delete subtasks.",
    });
  }

  for (const subtask of all) {
    if (
      subtask.status === SubtaskStatus.failed ||
      subtask.status === SubtaskStatus.blocked
    ) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: `${subtask.title} is ${subtask.status}: ${subtask.error ?? "no reason"}`,
        fix: "Cancel it, replace it, or block the whole task with evidence.",
      });
    }

    if (subtask.status !== SubtaskStatus.proposed) continue;

    if (!subtask.kind) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: "Proposed subtask has no kind.",
        fix: "Set a kind from the allowed list.",
      });
    } else if (config.kinds?.length && !config.kinds.includes(subtask.kind)) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: `Unknown kind "${subtask.kind}".`,
        fix: `Use one of: ${config.kinds.join(", ")}.`,
      });
    }

    if (
      subtask.input == null ||
      typeof subtask.input !== "object" ||
      Array.isArray(subtask.input)
    ) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: "Subtask input must be a JSON object.",
        fix: "Provide the smallest object the worker needs; use {} if none.",
      });
    } else if (JSON.stringify(subtask.input).length > maxInput) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: `Subtask input exceeds ${maxInput} characters.`,
        fix: "Pass only the fields this subtask needs.",
      });
    }
  }

  const orders = proposed.map((subtask) => subtask.order);
  if (new Set(orders).size !== orders.length) {
    issues.push({
      subtaskId: "",
      severity: "error",
      problem: "Proposed subtasks have duplicate order values.",
      fix: "Assign a unique order.",
    });
  }

  return issues;
}

async function validatePlan(
  task: TasksRow,
  config: ResolvedTaskConfig,
  options: { requireProposed: boolean },
): Promise<PlanReview> {
  const mechanical = mechanicalIssues(task.id, config, options.requireProposed);
  const proposed = listProposedSubtasks(task.id);

  const prompt = `TASK GOAL: ${task.prompt}
TASK INPUT: ${json(task.data, 12000)}
TASK RESULT SCHEMA:
${config.schema}
ALLOWED SUBTASK KINDS: ${config.kinds?.join(", ") || "any"}

CURRENT SUBTASKS:
${subtasksPrompt(task.id)}

PROPOSED SUBTASKS:
${json(proposed.map(subtaskSummary), 20000)}

Review this plan before execution. Check:
- subtasks are ordered and small enough for one worker
- each input object contains only data needed by that subtask
- the subtasks are not duplicated
- kinds are from the allowed list
- the description matches the result schema
- the subtasks are understandable
Report only severe problems.`;

  let review: PlanReview;
  try {
    review = await structured<PlanReview>({
      client: config.client,
      schema: PlanReviewSchema,
      system: "Return only JSON.",
      prompt,
      retries: 1,
      temperature: 0.1,
    });
  } catch (error) {
    review = {
      ok: false,
      issues: [
        {
          subtaskId: "",
          severity: "error",
          problem: `Plan review failed: ${errorText(error)}`,
          fix: "Retry planning with a smaller, simpler plan.",
        },
      ],
      missingData: [],
    };
  }

  const issues = [
    ...mechanical,
    ...review.issues.map((issue) => ({
      ...issue,
      severity: issue.severity,
    })),
  ];
  const ok = review.ok && !issues.some((issue) => issue.severity === "error");
  const combined = { ...review, ok, issues };

  updateTask(task.id, { validation: combined });
  return combined;
}

async function runDecomposer(
  task: TasksRow,
  config: ResolvedTaskConfig,
  prompt: string,
) {
  const tools = renderDecomposerTools(task.id, { kinds: config.kinds });
  const agent = createReActAgent({
    client: config.client,
    cwd: config.decomposer?.cwd ?? config.cwd,
    tools: Object.values(tools),
    systemPrompt: `${decomposerSystemPrompt} ${config.decomposer?.systemPromptAppend ?? ""}`,
    maxSteps: config.decomposer?.maxSteps ?? 12,
    temperature: config.decomposer?.temperature,
    maxTokens: config.decomposer?.maxTokens,
  });

  await agent.prompt(prompt);
  return getTask(task.id)!;
}

function initialPlanPrompt(task: TasksRow, config: ResolvedTaskConfig) {
  return `TASK GOAL: ${task.prompt}
TASK INPUT: ${json(task.data, 12000)}
RESULT SCHEMA:
${config.schema}
ALLOWED KINDS: ${config.kinds?.join(", ") || "any"}
MAX SUBTASKS: ${config.maxSubtasks ?? "reasonable"}

Create an ordered plan with createSubtask.
For every subtask:
- description: one worker-sized job with acceptance criteria;
- input: the smallest JSON object that worker needs, copied from task input;
- kind: one allowed kind;
- reportSchema: TS schema for the worker's structured result;
- workspace: path to workspace data the worker needs, e.g. "tasks.research.output".
  Omit if the worker doesn't need workspace access.
Do not execute the work. Do not repeat one subtask's job in another.`;
}

async function planInitialTask(task: TasksRow, config: ResolvedTaskConfig) {
  let current = await runDecomposer(task, config, initialPlanPrompt(task, config));
  if (current.status === TaskStatus.blocked) return false;

  let review = await validatePlan(task, config, { requireProposed: true });


  let reviewLoops = 0;
  while (!review.ok && reviewLoops < maxReviewLoops) {
    current = await runDecomposer(
      task,
      config,
      `Your plan failed validation. Fix the proposed subtasks with the tools.
TASK GOAL: ${task.prompt}
ISSUES:
${json(review.issues, 12000)}
CURRENT SUBTASKS:
${subtasksPrompt(task.id)}

Update, delete, cancel, or create proposed subtasks. Do not do the work.`,
    );
    review = await validatePlan(task, config, { requireProposed: true });
    reviewLoops++
  }

  if (reviewLoops === maxReviewLoops) {
    markTaskBlocked(
      task.id,
      `Plan validation failed: ${review.issues
        .map((issue) => issue.problem)
        .join("; ")}`,
    );
    return false;
  }

  promoteProposedSubtasks(task.id);
  return true;
}

async function replanTask(
  task: TasksRow,
  config: ResolvedTaskConfig,
  failed?: SubtasksRow,
) {
  reopenPendingSubtasks(task.id);

  const current = await runDecomposer(
    task,
    config,
    `Replan this task. Pending subtasks are proposed again.
TASK GOAL: ${task.prompt}
TASK INPUT: ${json(task.data, 12000)}
RESULT SCHEMA:
${config.schema}
ALLOWED KINDS: ${config.kinds?.join(", ") || "any"}

${failed ? `FAILED/BLOCKED SUBTASK:
${json(subtaskSummary(failed), 8000)}

If this subtask was incorrect or mismatched reality, cancel it and add a replacement.
If it can be fixed, cancel it and create a corrected subtask.` : "Revise the remaining plan if needed."}

CURRENT SUBTASKS:
${subtasksPrompt(task.id)}

Use the tools to revise pending work. Cancel failed/blocked subtasks that should not run.
Only call blockTask if the whole task is impossible.`,
  );

  if (current.status === TaskStatus.blocked) return false;

  let review = await validatePlan(task, config, { requireProposed: false });
  if (!review.ok) {
    const repaired = await runDecomposer(
      task,
      config,
      `Your replan failed validation. Fix the proposed subtasks.
TASK GOAL: ${task.prompt}
ISSUES:
${json(review.issues, 12000)}
CURRENT SUBTASKS:
${subtasksPrompt(task.id)}

Cancel failed/blocked subtasks, create replacements, or call blockTask if the whole task is impossible.`,
    );
    if (repaired.status === TaskStatus.blocked) return false;
    review = await validatePlan(task, config, { requireProposed: false });
  }

  if (!review.ok) {
    markTaskBlocked(
      task.id,
      `Replan validation failed: ${review.issues
        .map((issue) => issue.problem)
        .join("; ")}`,
    );
    return false;
  }

  promoteProposedSubtasks(task.id);
  return true;
}

async function mergeTaskData(task: TasksRow, config: ResolvedTaskConfig) {
  const subtasks = listSubtasks(task.id);
  const prompt = `Merge the task outputs into one JSON object matching the schema.

TASK GOAL: ${task.prompt}
CURRENT TASK DATA:
${json(task.data, 12000)}

TASK RESULT SCHEMA:
${config.schema}

SUBTASKS:
${json(subtasks.map(subtaskSummary), 40000)}

Rules:
- Use only facts supported by subtask outputs.
- Resolve duplicate or inconsistent values; prefer completed outputs with more specific evidence.
- Keep failed or cancelled subtasks out unless their error explains missing data.
- Return the complete merged object.`;

  const data = await structured({
    client: config.client,
    schema: parseTsSchema(config.schema),
    system: mergerSystemPrompt,
    prompt,
    retries: 1,
    temperature: 0.1,
  });

  updateTask(task.id, { data });
  return data;
}

/**
 * Generate a concise plaintext summary of a completed task's output.
 */
async function generateTaskSummary(
  task: TasksRow,
  config: ResolvedTaskConfig,
): Promise<string> {
  try {
    const result = await structured<{ summary: string }>({
      client: config.client,
      schema: parseTsSchema("type Schema = { summary: string }"),
      system:
        "Summarize the task output concisely in 1-3 sentences. Include key numbers and findings.",
      prompt: `Task: ${task.prompt}\n\nOutput:\n${JSON.stringify(task.data, null, 2)}`,
      temperature: 0.3,
      retries: 0,
    });
    return result.summary;
  } catch {
    return `${task.prompt.slice(0, 80)}… (${Object.keys(task.data ?? {}).length} keys)`;
  }
}

function trace(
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

export async function doTask(inputConfig: TaskConfig): Promise<TaskOutput> {
  const config = resolveTaskConfig(inputConfig);
  const sessionId = crypto.randomUUID();
  const task = createTask({
    prompt: config.prompt,
    data: config.input ?? {},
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
          subtask.status === SubtaskStatus.failed ||
          subtask.status === SubtaskStatus.blocked,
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
    if (current.status !== TaskStatus.blocked) {
      trace(config.client, sessionId, "merge", { taskId: task.id });
      await mergeTaskData(current, config);
    }

    const afterMerge = getTask(task.id)!;
    if (afterMerge.status !== TaskStatus.blocked) {
      trace(config.client, sessionId, "check", { taskId: task.id });
      await runTaskChecks(afterMerge, config);
    }

    // Store task output in workspace and generate summary
    if (config.workspace && afterMerge.status !== TaskStatus.blocked) {
      config.workspace.setTaskOutput(config.taskLabel, afterMerge.data);

      // Generate LLM summary
      try {
        const summary = await generateTaskSummary(afterMerge, config);
        config.workspace.setTaskSummary(config.taskLabel, summary);
      } catch {
        // Summary is optional — don't fail the task if it errors
        config.workspace.setTaskSummary(
          config.taskLabel,
          `${config.taskLabel}: ${afterMerge.status}`,
        );
      }
    }

    return taskOutput(task.id);
  } catch (error) {
    markTaskBlocked(task.id, errorText(error));
    return taskOutput(task.id);
  }
}
