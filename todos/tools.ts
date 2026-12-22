import * as crud from "./crud";
import { SubtaskStatus } from "./constants";
import type { SubtasksRow } from "./types";

import {
  defineTool,
  stringEnum,
  toToolResult,
  Type,
} from "../shared/agent/core/tool";
import { parseTsSchema } from "../shared/agent/core/schema";
import { logger } from "../shared/utils";
import { run as runJq } from "@gabrielbryk/jq-ts";
import { compileSchema } from "json-schema-library";

function compileReportSchema(schema?: string) {
  return schema ? compileSchema(parseTsSchema(schema) as any) : null;
}

const JsonObject = Type.Object(
  {},
  {
    additionalProperties: true,
    description:
      "A JSON object containing only the data this subtask needs. Keep it small.",
  },
);

function subtaskView(subtask: SubtasksRow) {
  return {
    id: subtask.id,
    title: subtask.title,
    description: subtask.description,
    status: subtask.status,
    order: subtask.order,
    kind: subtask.kind,
    input: subtask.input,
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

export function renderTodoManagerTools(taskId: string, schema?: string) {
  const updateTaskTool = defineTool({
    name: "Update task",
    description:
      "Update status or notes of the current task. Omit a field to leave it unchanged.",
    parameters: Type.Object({
      status: Type.Optional(Type.String()),
      notes: Type.Optional(Type.String()),
    }),
    execute: async (params) => {
      try {
        crud.updateTask(taskId, {
          ...(params.status !== undefined ? { status: params.status } : {}),
          ...(params.notes !== undefined ? { notes: params.notes } : {}),
        });
        return toToolResult("ok");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const getTaskData = defineTool({
    name: "Get task data",
    description: "Read the current task data, optionally through a jq filter.",
    parameters: Type.Object({
      filter: Type.Optional(Type.String()),
    }),
    execute: async (params) => {
      const task = crud.getTask(taskId)!;
      if (params.filter) {
        return toToolResult(runJq(params.filter, task.data as any));
      }
      return toToolResult(task.data as any);
    },
  });

  const getSubtasksTool = defineTool({
    name: "Get subtasks",
    description: "List all subtasks of the current task.",
    parameters: Type.Null(),
    execute: async () => {
      return toToolResult({
        subtasks: crud.listSubtasks(taskId).map(subtaskView),
      });
    },
  });

  const createSubtaskTool = defineTool({
    name: "Create subtask",
    description:
      "Create a subtask. Give it a concrete description, the smallest input object it needs, and optionally a TS schema for its structured result.",
    parameters: Type.Object({
      title: Type.String(),
      description: Type.String(),
      order: Type.Optional(Type.Integer()),
      kind: Type.Optional(Type.String()),
      input: Type.Optional(JsonObject),
      reportSchema: Type.Optional(Type.String()),
      workspace: Type.Optional(
        Type.Union([Type.String(), Type.Array(Type.String())], {
          description:
            "Workspace path for scoped data access, e.g. 'tasks.research.output' or [\"tasks.research.output\", \"tasks.targetResearch.output\"]. Use '.' for full read-only access.",
        }),
      ),
    }),
    execute: async (params) => {
      try {
        const subtask = crud.createSubtask({
          title: params.title,
          description: params.description,
          taskId,
          order: params.order,
          kind: params.kind,
          input: params.input,
          schema: params.reportSchema ?? "",
          workspace: params.workspace,
        });
        return toToolResult(`Created subtask ${subtask.id}.`);
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  return {
    updateTaskTool,
    getTaskData,
    getSubtasksTool,
    createSubtaskTool,
  };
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
      input: JsonObject,
      order: Type.Optional(Type.Integer()),
      reportSchema: Type.Optional(
        Type.String({
          description:
            "TS schema for the worker result, e.g. `type Schema = { url: string }`.",
        }),
      ),
      workspace: Type.Optional(
        Type.Union([Type.String(), Type.Array(Type.String())], {
          description:
            "Workspace path for scoped data access, e.g. 'tasks.research.output' or [\"tasks.research.output\", \"tasks.targetResearch.output\"]. Use '.' for full read-only access. The worker's `workspace` global will be scoped to this path.",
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
          order: params.order,
          schema: params.reportSchema ?? "",
          status: SubtaskStatus.proposed,
          workspace: params.workspace,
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
      input: Type.Optional(JsonObject),
      order: Type.Optional(Type.Integer()),
      reportSchema: Type.Optional(Type.String()),
      workspace: Type.Optional(
        Type.Union([Type.String(), Type.Array(Type.String())]),
      ),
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
          ...(params.order !== undefined ? { order: params.order } : {}),
          ...(params.reportSchema !== undefined
            ? { schema: params.reportSchema }
            : {}),
          ...(params.workspace !== undefined
            ? { workspace: params.workspace }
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

  return {
    createSubtaskTool,
    updateSubtaskTool,
    deleteSubtaskTool,
    cancelSubtaskTool,
    getSubtasksTool,
    getTaskData,
    blockTaskTool,
  };
}

export function renderTodoWorkerTools(subtaskId: string, schema?: string) {
  const compiledSchema = compileReportSchema(schema);

  const workerResultTool = defineTool({
    name: "Report subtask result",
    description:
      "Report this subtask's structured JSON result. The result is validated against the stored TS schema.",
    parameters: Type.Object({
      resultJSON: Type.String({
        description: `The structured result as JSON. Schema: ${schema ?? "any JSON value"}`,
      }),
    }),

    execute: async (params, ctx) => {
      try {
        const subtask = crud.getSubtask(subtaskId);
        if (!subtask) {
          throw new Error(`No subtask with id ${subtaskId}`);
        }

        const output = JSON.parse(params.resultJSON);
        if (compiledSchema) {
          const { valid, errors } = compiledSchema.validate(output);
          if (!valid) {
            throw new Error(
              `Result invalid: ${JSON.stringify(errors)}. Expected data to comply with schema ${schema}.`,
            );
          }
        }

        crud.updateSubtask(subtaskId, {
          status: SubtaskStatus.done,
          output,
          error: null,
        });
        ctx.stop();
        return toToolResult("ok");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  const reportBlock = defineTool({
    name: "Report blocking issue",
    description:
      "Use when this subtask cannot be completed because its description, input or tools do not match reality.",
    parameters: Type.Object({
      blockedReason: Type.String(),
    }),

    execute: async (params, ctx) => {
      try {
        crud.updateSubtask(subtaskId, {
          status: SubtaskStatus.blocked,
          error: params.blockedReason,
        });
        logger.error(params.blockedReason);
        ctx.stop();
        return toToolResult("ok");
      } catch (e) {
        return toToolResult({ error: (e as Error).message }, true);
      }
    },
  });

  return { workerResultTool, reportBlock };
}
