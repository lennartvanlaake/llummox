import { createReActAgent } from "../../../shared/agent/core/agent";
import {
  structuredResult,
  StructuredOutputError,
} from "../../../shared/agent/core/structured";
import { stringEnum, Type } from "../../../shared/agent/core/tool";
import { SubtaskStatus, TaskStatus } from "../../constants";
import {
  getTask,
  listProposedSubtasks,
  listSubtasks,
  markTaskBlocked,
  promoteProposedSubtasks,
  reopenPendingSubtasks,
  updateTask,
} from "../../crud";
import { renderDecomposerTools } from "../../tools";
import type { ResolvedTaskConfig } from "../config";
import type { SubtasksRow, TasksRow } from "../../types";
import { json, subtaskSummary, subtasksPrompt } from "../utils";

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

const decomposerSystemPrompt = `You are a decomposer. Split one task into small, ordered subtasks.
Your chat output is irrelevant (answer "."), excusively use the provided tools (createSubtask) to create subtasks. Do not do the work yourself.
Every subtask needs a concrete description, a small input JSON object, a kind, and a TS result schema.`;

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
    const result = await structuredResult<PlanReview>({
      client: config.client,
      schema: PlanReviewSchema,
      system: "Return only JSON.",
      prompt,
      retries: 2,
      temperature: 0.1,
    });
    review = result.data;
  } catch (error) {
    const detail =
      error instanceof StructuredOutputError && error.raw
        ? `${error.message}\nInvalid output was:\n${error.raw}`
        : error instanceof Error
          ? error.message
          : String(error);
    review = {
      ok: false,
      issues: [
        {
          subtaskId: "",
          severity: "error",
          problem: `Plan review output error: ${detail}`,
          fix:
            "Review output must be valid JSON matching the schema. " +
            "Keep the plan small and correct, and return only JSON.",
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
- dataTemplate (required): the text shown to the worker as TASK DATA VIEW.
  It is rendered at worker runtime: write \${workspace.path} to insert the live
  workspace value as JSON. Label each value with a short explanation, e.g.
  "Source pages (from research): \${workspace.tasks.research.output.pages}".
  Only reference paths inside this subtask's workspace scope.
Do not execute the work. Do not repeat one subtask's job in another.`;
}

export async function planInitialTask(task: TasksRow, config: ResolvedTaskConfig) {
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

  if (!review.ok) {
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

export async function replanTask(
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
  let reviewLoops = 0;
  while (!review.ok && reviewLoops < maxReviewLoops) {
    const repaired = await runDecomposer(
      task,
      config,
      `Your replan failed validation. Fix the proposed subtasks and retry.
TASK GOAL: ${task.prompt}
ISSUES:
${json(review.issues, 12000)}
CURRENT SUBTASKS:
${subtasksPrompt(task.id)}

Cancel failed/blocked subtasks, create replacements, or call blockTask if the whole task is impossible.`,
    );
    if (repaired.status === TaskStatus.blocked) return false;
    review = await validatePlan(task, config, { requireProposed: false });
    reviewLoops++;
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