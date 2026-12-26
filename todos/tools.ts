import * as crud from "./crud";
import { SubtaskStatus } from "./constants";
import type { SubtasksRow } from "./types";

import {
  defineTool,
  stringEnum,
  toToolResult,
  Type,
} from "../shared/agent/core/tool";
import { logger } from "../shared/utils";

const InputSource = Type.String({
  description:
    'JS object literal string with JSON syntax, e.g. \'{ "city": "${workspace.tasks.research.output.city}" }\'. Values are literals or ${workspace...} references. May be empty.',
});

const InputSchemaSource = Type.String({
  description:
    'TS declaration string for the worker data, e.g. \'declare const data: { city: string }\'. May be empty. Keys must match input.',
});

function subtaskView(subtask: SubtasksRow) {
  return {
    id: subtask.id,
    title: subtask.title,
    description: subtask.description,
    status: subtask.status,
    order: subtask.order,
    kind: subtask.kind,
    input: subtask.input,
    inputSchema: subtask.inputSchema,
    output: subtask.output,
    error: subtask.error,
  };
}

function assertTaskSubtask(taskId: string, subtaskId: string) {
  const subtask = crud.getSubtask(subtaskId);
  if (!subtask || subtask.taskId !== taskId) {
    throw new Error(`No subtask ${subtaskId} in task ${taskId}`);
  }
  return subtask;
}

export function renderDecomposerTools(
  taskId: string,
  options: { kinds?: string[] } = {},
) {
  const kinds = options.kinds ?? [];
  const kindSchema = kinds.length
    ? stringEnum(kinds, { description: "Subtask kind." })
    : Type.String({ description: "Subtask kind." });

  const createSubtaskTool = defineTool({
    name: "Create subtask",
    description:
      "Create a proposed subtask. Use the smallest input object the worker needs. Do not do the work yourself.",
    parameters: Type.Object({
      title: Type.String(),
      description: Type.String({
        description:
          "Concrete instructions for one worker. Include acceptance criteria.",
      }),
      kind: kindSchema,
      input: InputSource,
      inputSchema: InputSchemaSource,
      order: Type.Optional(Type.Integer()),
      reportSchema: Type.Optional(
        Type.String({
          description:
            "TS schema for the worker result, e.g. `type Schema = { url: string }`.",
        }),
      ),
    }),
    execute: async (params) => {
      try {
        const subtask = crud.createSubtask({
          taskId,
          title: params.title,
          description: params.description,
          kind: params.kind,
          input: params.input,
          inputSchema: params.inputSchema,
          order: params.order,
          schema: params.reportSchema ?? "",
          status: SubtaskStatus.proposed,
        });
        return toToolResult(
          `Created proposed subtask ${subtask.id} at order ${subtask.order}.`,
        );
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const updateSubtaskTool = defineTool({
    name: "Update proposed subtask",
    description:
      "Revise a still-proposed subtask. Omit fields to leave them unchanged.",
    parameters: Type.Object({
      subtaskId: Type.String(),
      title: Type.Optional(Type.String()),
      description: Type.Optional(Type.String()),
      kind: Type.Optional(kindSchema),
      input: Type.Optional(InputSource),
      inputSchema: Type.Optional(InputSchemaSource),
      order: Type.Optional(Type.Integer()),
      reportSchema: Type.Optional(Type.String()),
    }),
    execute: async (params) => {
      try {
        const subtask = assertTaskSubtask(taskId, params.subtaskId);
        if (subtask.status !== SubtaskStatus.proposed) {
          throw new Error(
            `Subtask ${subtask.id} is ${subtask.status}, not proposed`,
          );
        }
        crud.updateSubtask(subtask.id, {
          ...(params.title !== undefined ? { title: params.title } : {}),
          ...(params.description !== undefined
            ? { description: params.description }
            : {}),
          ...(params.kind !== undefined ? { kind: params.kind } : {}),
          ...(params.input !== undefined ? { input: params.input } : {}),
          ...(params.inputSchema !== undefined
            ? { inputSchema: params.inputSchema }
            : {}),
          ...(params.order !== undefined ? { order: params.order } : {}),
          ...(params.reportSchema !== undefined
            ? { schema: params.reportSchema }
            : {}),
        });
        return toToolResult("updated");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const deleteSubtaskTool = defineTool({
    name: "Delete proposed subtask",
    description: "Delete a proposed subtask that should not be executed.",
    parameters: Type.Object({ subtaskId: Type.String() }),
    execute: async (params) => {
      try {
        const subtask = assertTaskSubtask(taskId, params.subtaskId);
        if (subtask.status !== SubtaskStatus.proposed) {
          throw new Error(
            `Subtask ${subtask.id} is ${subtask.status}, not proposed`,
          );
        }
        crud.deleteSubtask(subtask.id);
        return toToolResult("deleted");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const cancelSubtaskTool = defineTool({
    name: "Cancel subtask",
    description:
      "Cancel a failed or blocked subtask. Use after deciding it is incorrect or must be replaced.",
    parameters: Type.Object({
      subtaskId: Type.String(),
      reason: Type.String(),
    }),
    execute: async (params) => {
      try {
        const subtask = assertTaskSubtask(taskId, params.subtaskId);
        if (subtask.status === SubtaskStatus.done) {
          throw new Error(`Subtask ${subtask.id} is already done`);
        }
        crud.cancelSubtask(subtask.id, params.reason);
        return toToolResult("cancelled");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const getSubtasksTool = defineTool({
    name: "Get subtasks",
    description: "List all subtasks with status, input and result.",
    parameters: Type.Null(),
    execute: async () =>
      toToolResult({
        subtasks: crud.listSubtasks(taskId).map(subtaskView),
      }),
  });

  const getTaskData = defineTool({
    name: "Get task data",
    description: "Read the current task data.",
    parameters: Type.Null(),
    execute: async () => toToolResult(crud.getTask(taskId)?.data ?? {}),
  });

  const blockTaskTool = defineTool({
    name: "Block task",
    description:
      "Use only when the whole task is impossible with the available tools or reality contradicts the goal.",
    parameters: Type.Object({
      reason: Type.String({
        description: "Concrete evidence for why the whole task is blocked.",
      }),
    }),
    execute: async (params) => {
      crud.markTaskBlocked(taskId, params.reason);
      logger.error(`Task ${taskId} blocked: ${params.reason}`);
      return toToolResult("task blocked");
    },
  });

  const finishPlanningTool = defineTool({
    name: "Finish planning",
    description:
      "Call when the plan is complete. Stops the decomposer. Pass any short summary.",
    parameters: Type.Any(),
    execute: async () => toToolResult("planning finished"),
  });

  return {
    createSubtaskTool,
    updateSubtaskTool,
    deleteSubtaskTool,
    cancelSubtaskTool,
    getSubtasksTool,
    getTaskData,
    blockTaskTool,
    finishPlanningTool,
  };
}

export function renderTodoWorkerTools(subtaskId: string, schema?: string) {

  const workerResultTool = defineTool({
    name: "Report subtask result",
    jsName: "reportResult",
    description:
      "Report this subtask's structured result and stop. Pass the value directly.",
    parameters: Type.Any(),

    execute: async (value) => {
      try {
        const subtask = crud.getSubtask(subtaskId);
        if (!subtask) {
          throw new Error(`No subtask with id ${subtaskId}`);
        }

        const output = typeof value === "string" ? JSON.parse(value) : value;

        crud.updateSubtask(subtaskId, {
          status: SubtaskStatus.done,
          output,
          error: null,
        });
        return toToolResult("ok");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const reportFailure = defineTool({
    name: "Report blocking issue",
    jsName: "reportFailure",
    description:
      "Use when this subtask cannot be completed. Pass the failure reason directly.",
    parameters: Type.Any(),

    execute: async (value) => {
      try {
        const reason =
          typeof value === "string" ? value : JSON.stringify(value);
        crud.updateSubtask(subtaskId, {
          status: SubtaskStatus.blocked,
          error: reason,
        });
        logger.error(reason);
        return toToolResult("ok");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  return { workerResultTool, reportFailure };
}
