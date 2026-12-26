import { createCodeActAgent } from "../../../shared/agent/codeact/agent";
import { SubtaskStatus } from "../../constants";
import { getSubtask, updateSubtask } from "../../crud";
import { renderTodoWorkerTools } from "../../tools";
import type { ResolvedTaskConfig } from "../config";
import type { SubtasksRow, TasksRow } from "../../types";
import {
  errorText,
  resolveInput,
  validateInputKeys,
} from "../utils";
import { runSubtaskChecks } from "./checks";

const workerSystemPrompt = `You are a worker. Execute exactly one subtask and report structured JSON.
Use only the provided data and task context. Do not do work outside your subtask.
If the subtask cannot be completed, report the blocking issue.

Your input data is available as the JavaScript global \`data\`. Access it in code, e.g. \`data.city\`.
Report your result as an object matching the RESULT TYPE below.

You MUST write JavaScript code blocks to call one of the available tools.
Never respond with plain text alone — always include a JS code block that
calls "Report subtask result" or "Report blocking issue" when you are done.`;

function createWorker(
  taskId: string,
  subtask: SubtasksRow,
  config: ResolvedTaskConfig,
  data: Record<string, unknown>,
  typeInfo: string,
) {
  const workerTools = renderTodoWorkerTools(
    subtask.id,
    subtask.schema ?? undefined,
  );

  return createCodeActAgent({
    client: config.client,
    cwd: config.worker.cwd ?? config.cwd,
    tools: [
      workerTools.workerResultTool,
      workerTools.reportFailure,
      ...(config.worker.tools ?? []),
    ],
    systemPrompt: `${workerSystemPrompt}\n\n${typeInfo}\n${config.worker.systemPromptAppend ?? ""}`,
    maxSteps: config.worker.maxSteps ?? 14,
    temperature: config.worker.temperature,
    maxTokens: config.worker.maxTokens,
    globals: { data },
    reportResult: workerTools.workerResultTool,
    reportFailure: workerTools.reportFailure,
    hooks: config.workerMiddlewares
      ? { middleware: config.workerMiddlewares }
      : undefined,
  });
}

function renderTypeInfo(subtask: SubtasksRow) {
  const blocks: string[] = [];
  if (subtask.inputSchema) {
    blocks.push(`INPUT DATA TYPE:\n${subtask.inputSchema}`);
  }
  if (subtask.schema) {
    blocks.push(`RESULT TYPE:\n${subtask.schema}`);
  }
  return blocks.join("\n\n");
}

export async function executeSubtask(
  task: TasksRow,
  subtask: SubtasksRow,
  config: ResolvedTaskConfig,
) {
  updateSubtask(subtask.id, {
    status: SubtaskStatus["in-progress"],
    attempts: subtask.attempts + 1,
    error: null,
  });

  const maxAttempts = config.maxWorkerRetries + 1;
  let priorError: string | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = await runWorkerAttempt(
      task,
      subtask,
      config,
      attempt,
      priorError,
    );

    if (result.kind === "done") {
      const after = getSubtask(subtask.id);
      if (!after) return;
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
      return;
    }

    if (result.kind === "terminal") return;

    priorError = result.error;
    if (attempt < maxAttempts - 1) {
      updateSubtask(subtask.id, { error: priorError });
      continue;
    }

    updateSubtask(subtask.id, {
      status: SubtaskStatus.failed,
      error: priorError,
    });
  }
}

type AttemptResult =
  | { kind: "done" }
  | { kind: "terminal" }
  | { kind: "retry"; error: string };

async function runWorkerAttempt(
  task: TasksRow,
  subtask: SubtasksRow,
  config: ResolvedTaskConfig,
  attempt: number,
  priorError: string | undefined,
): Promise<AttemptResult> {
  // Input resolution errors are recoverable: feed them back to the worker as
  // a PRIOR ERROR instead of stopping the task.
  let data: Record<string, unknown> = {};
  let setupError: string | undefined;
  try {
    data = resolveInput(subtask.input, config.workspace);
    validateInputKeys(data, subtask.inputSchema);
  } catch (error) {
    setupError = `Input setup error: ${errorText(error)}`;
  }

  const feedback = [priorError, setupError].filter(Boolean).join("\n");
  const prompt = `TASK CONTEXT ONLY: ${task.prompt}

SUBTASK: ${subtask.title}
DESCRIPTION: ${subtask.description}
KIND: ${subtask.kind ?? "none"}
ATTEMPT: ${subtask.attempts + attempt + 1}
${feedback ? `PRIOR ERROR: ${feedback}\nFix this error before reporting a result. If you cannot fix it, report a blocking issue.` : ""}

Report your structured result with the result tool. If the subtask is wrong or impossible, report a blocking issue.`;

  let agent: ReturnType<typeof createWorker>;
  try {
    agent = createWorker(
      task.id,
      subtask,
      config,
      data,
      renderTypeInfo(subtask),
    );
  } catch (error) {
    return { kind: "retry", error: `Failed to create worker: ${errorText(error)}` };
  }

  try {
    await agent.prompt(prompt);
  } catch (error) {
    return { kind: "retry", error: `Worker error: ${errorText(error)}` };
  }

  const after = getSubtask(subtask.id);
  if (!after) return { kind: "terminal" };

  if (after.status === SubtaskStatus["in-progress"]) {
    const lastText = agent.getLastAssistantText();
    const detail = lastText
      ? `Last assistant message:
${lastText}`
      : "(no assistant output)";
    return {
      kind: "retry",
      error: `Worker ended without reporting a result or blocker. ${detail}`,
    };
  }

  return { kind: "done" };
}