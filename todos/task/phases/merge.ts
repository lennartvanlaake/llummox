import { parseTsSchema } from "../../../shared/agent/core/schema";
import { structured } from "../../../shared/agent/core/structured";
import { listSubtasks, updateTask } from "../../crud";
import type { ResolvedTaskConfig } from "../config";
import type { TasksRow } from "../../types";
import { json, subtaskSummary } from "../utils";

const mergerSystemPrompt = `You merge the structured outputs of completed subtasks into one JSON object.
Resolve overlaps and inconsistencies. Preserve facts supported by the subtask outputs.
Return only JSON matching the requested schema.`;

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

export async function mergeTaskData(task: TasksRow, config: ResolvedTaskConfig) {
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

export async function finalizeTaskOutput(
  task: TasksRow,
  config: ResolvedTaskConfig,
) {
  const afterMerge = task;
  if (afterMerge.status !== "blocked") {
    // Store task output in workspace and generate summary
    if (config.workspace) {
      config.workspace.setTaskOutput(config.taskLabel, afterMerge.data);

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
  }
}