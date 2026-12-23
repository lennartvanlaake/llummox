import { createCodeActAgent } from "../../../shared/agent/codeact/agent";
import { SubtaskStatus } from "../../constants";
import { getSubtask, updateSubtask } from "../../crud";
import { renderTodoWorkerTools } from "../../tools";
import type { ResolvedTaskConfig } from "../config";
import type { SubtasksRow, TasksRow } from "../../types";
import { json, errorText, renderDataTemplate } from "../utils";
import { runSubtaskChecks } from "./checks";

const workerSystemPrompt = `You are a worker. Execute exactly one subtask and report structured JSON.
Use only the provided input and task context. Do not do work outside your subtask.
If the subtask cannot be completed, report the blocking issue.

You MUST write JavaScript code blocks to call one of the available tools.
Never respond with plain text alone — always include a JS code block that
calls "Report subtask result" or "Report blocking issue" when you are done.`;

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
      workerTools.reportFailure,
      ...(config.worker.tools ?? []),
    ],
    systemPrompt: `${workerSystemPrompt}${scopeInfo} ${config.worker.systemPromptAppend ?? ""}`,
    maxSteps: config.worker.maxSteps ?? 14,
    temperature: config.worker.temperature,
    maxTokens: config.worker.maxTokens,
    workspace: workspaceView,
    reportResult: workerTools.workerResultTool,
    reportFailure: workerTools.reportFailure,
    hooks: config.workerMiddlewares
      ? { middleware: config.workerMiddlewares }
      : undefined,
  });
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

  // Create scoped workspace view if the subtask has a workspace path
  let workspaceView: object | undefined;
  let workspaceScope: string | undefined;
  if (subtask.workspace && config.workspace) {
    workspaceScope = Array.isArray(subtask.workspace)
      ? subtask.workspace.join(", ")
      : subtask.workspace;
    workspaceView = config.workspace.createScope(subtask.workspace);
  }

  if (!subtask.dataTemplate) {
    throw new Error(
      `Subtask ${subtask.id} has no dataTemplate. The decomposer must supply one.`,
    );
  }
  const dataView = renderDataTemplate(
    subtask.dataTemplate,
    config.workspace,
    subtask.workspace,
  );
  const prompt = `TASK CONTEXT ONLY: ${task.prompt}

SUBTASK: ${subtask.title}
DESCRIPTION: ${subtask.description}
KIND: ${subtask.kind ?? "none"}
INPUT: ${json(subtask.input)}
TASK DATA VIEW: ${dataView}
ATTEMPT: ${subtask.attempts + 1}
${subtask.error ? `PRIOR ERROR: ${subtask.error}` : ""}

Report your structured result with the result tool. If the subtask is wrong or impossible, report a blocking issue.`;

  let agent: ReturnType<typeof createWorker>;
  try {
    agent = createWorker(
      task.id,
      subtask,
      config,
      workspaceView,
      workspaceScope,
    );
  } catch (error) {
    updateSubtask(subtask.id, {
      status: SubtaskStatus.failed,
      error: `Failed to create worker: ${errorText(error)}`,
    });
    return;
  }

  try {
    await agent.prompt(prompt);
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
    const lastText = agent.getLastAssistantText();
    const detail = lastText
      ? `Last assistant message:
${lastText}`
      : "(no assistant output)";
    updateSubtask(subtask.id, {
      status: SubtaskStatus.failed,
      error: `Worker ended without reporting a result or blocker. ${detail}`,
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