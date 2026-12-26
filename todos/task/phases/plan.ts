import { createCodeActAgent } from "../../../shared/agent/codeact/agent";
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
import { renderScopeDeclaration } from "../../../shared/agent/workspace/injector";
import { renderDecomposerTools } from "../../tools";
import type { ResolvedTaskConfig } from "../config";
import type { SubtasksRow, TasksRow } from "../../types";
import {
  json,
  subtaskSummary,
  subtasksPrompt,
  declaredInputKeys,
  parseInputKeys,
} from "../utils";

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

const decomposerSystemPrompt = `You are a planner. Split one task into small, ordered subtasks.
Write JavaScript code blocks that call the provided tools (createSubtask, updateProposedSubtask, etc.) to build the plan. Do not do the work yourself.
You do NOT read files and have NO filesystem tools: no fs, no read, no search. Workers do the reading later. Your only inputs are the TASK INPUT text and the read-only \`workspace\` data object. Decide what workers should investigate and describe it in subtask descriptions. Use \`workspace\` only to copy data paths into subtask inputs — do not hunt for APIs or try to read file contents.
Every subtask needs a concrete description, kind, input object literal string, matching TS input declaration, and TS result schema.`;

export function renderImportantDataHint(
  hints: ResolvedTaskConfig["importantDataHint"],
): string {
  if (!hints?.length) return "";
  const entries = hints
    .map((hint) => `  - ${hint.path}: ${hint.note}`)
    .join("\n");
  return `\nThe whole workspace is available, but these paths are particularly important for planning:\n${entries}`;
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

    if (typeof subtask.input !== "string" && subtask.input != null) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: "Subtask input must be a JS object literal string.",
        fix: "Provide a JSON-syntax object literal string; use '{}' if none.",
      });
    } else if (subtask.input && subtask.input.length > maxInput) {
      issues.push({
        subtaskId: subtask.id,
        severity: "error",
        problem: `Subtask input exceeds ${maxInput} characters.`,
        fix: "Pass only the fields this subtask needs.",
      });
    }

    if (subtask.input) {
      try {
        const input = parseInputKeys(subtask.input);
        const declared = declaredInputKeys(subtask.inputSchema);
        if (declared.length) {
          const missing = declared.filter((key) => !input.includes(key));
          const extra = input.filter((key) => !declared.includes(key));
          if (missing.length || extra.length) {
            throw new Error(
              `Missing: [${missing.join(", ")}]. Extra: [${extra.join(", ")}].`,
            );
          }
        }
      } catch (error) {
        issues.push({
          subtaskId: subtask.id,
          severity: "error",
          problem: `Subtask input is invalid or keys do not match inputSchema: ${error instanceof Error ? error.message : String(error)}`,
          fix: "Use JSON-syntax object literal and matching TS declaration keys.",
        });
      }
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
  const agent = createCodeActAgent({
    client: config.client,
    cwd: config.decomposer?.cwd ?? config.cwd,
    tools: Object.values(tools),
    systemPrompt: `${decomposerSystemPrompt} ${renderImportantDataHint(config.importantDataHint)} ${config.decomposer?.systemPromptAppend ?? ""}`,
    maxSteps: config.decomposer?.maxSteps ?? 30,
    temperature: config.decomposer?.temperature,
    maxTokens: config.decomposer?.maxTokens,
    workspace: config.workspace?.getRoot(),
    reportResult: tools.finishPlanningTool,
  });

  await agent.prompt(prompt);
  return getTask(task.id)!;
}

function initialPlanPrompt(task: TasksRow, config: ResolvedTaskConfig) {
  const workspace = config.workspace
    ? renderScopeDeclaration(config.workspace, ".")
    : "No workspace is available for this task. Pass literal values in subtask inputs.";
  return `TASK GOAL: ${task.prompt}
TASK INPUT: ${json(task.data, 12000)}
RESULT SCHEMA:
${config.schema}
ALLOWED KINDS: ${config.kinds?.join(", ") || "any"}
MAX SUBTASKS: ${config.maxSubtasks ?? "reasonable"}

Create an ordered plan with createSubtask.
For every subtask:
- description: one worker-sized job with acceptance criteria;
- kind: one allowed kind;
- reportSchema: TS schema for the worker's structured result;
- input: a JS object literal string in JSON syntax containing only the data
  the worker needs. Values are literals or workspace references such as
  "\${workspace.tasks.research.output.pages}". Use '{}' if none.
- inputSchema: a TS declaration string for the worker's data, e.g.
  'declare const data: { pages: string[] }'. Its keys must match input.
${workspace}
${config.workspace ? `The JS global \`workspace\` is available for read-only exploration. Inspect any preflight data first, then build the plan with createSubtask calls. Do not send bare expressions as answers.` : "Do not reference \`workspace\`; it is not available."}
References resolve at worker runtime, so you may reference outputs of earlier
subtasks that have not run yet. All task input you need is included above.
Once all subtasks are created, call finishPlanning() immediately without
re-checking the plan. Do not do the work yourself.`;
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

Update, delete, cancel, or create proposed subtasks with JS tool calls.
Call finishPlanning() when done. Do not do the work.`,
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

Use JS tool calls to revise pending work. Cancel failed/blocked subtasks that should not run.
Call finishPlanning() when done. Only call blockTask if the whole task is impossible.`,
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

Cancel failed/blocked subtasks, create replacements, or call blockTask if the whole task is impossible.
Call finishPlanning() when done.`,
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