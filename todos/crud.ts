import { randomUUIDv7 } from "bun";
import { parseTsSchema } from "../shared/agent/core/schema.ts";
import { SubtaskStatus, TaskStatus } from "./constants.ts";
import { all, get, run } from "./db.ts";
import type {
  NewProject,
  NewSubtask,
  NewTask,
  ProjectUpdate,
  ProjectsRow,
  SubtaskUpdate,
  SubtasksRow,
  TaskCheckRow,
  TaskUpdate,
  TasksRow,
} from "./types.ts";

type TaskDbRow = Omit<TasksRow, "data" | "validation"> & {
  data: string | null;
  validation: string | null;
};

type SubtaskDbRow = Omit<SubtasksRow, "input" | "output" | "workspace"> & {
  input: string | null;
  output: string | null;
  workspace: string | null;
  /** Legacy column kept for databases created before 002. */
  result?: string | null;
};

function parseJson(value: string | null | undefined): unknown {
  if (value == null) return null;
  try {
    return JSON.parse(value);
  } catch {
    // Legacy `result` rows may contain plain text such as a blocked reason.
    return value;
  }
}

function stringifyJson(value: unknown): string | null {
  if (value === undefined) return null;
  return JSON.stringify(value);
}

function parseTask(row: TaskDbRow): TasksRow {
  return {
    ...row,
    data: parseJson(row.data) ?? {},
    validation: parseJson(row.validation),
  };
}

function parseSubtask(row: SubtaskDbRow): SubtasksRow {
  const output = row.output ?? row.result ?? null;
  return {
    ...row,
    input: parseJson(row.input),
    output: parseJson(output),
    error: row.error ?? null,
    attempts: row.attempts ?? 0,
    workspace: row.workspace ? parseJson(row.workspace) : null,
  };
}

//
// ---- Tasks ----
//
export function getTask(id: string) {
  const row = get<TaskDbRow>("tasks/get.sql", { id });
  return row ? parseTask(row) : undefined;
}

export function createTask(values: NewTask) {
  const row = get<TaskDbRow>("tasks/create.sql", {
    id: randomUUIDv7(),
    status: TaskStatus.todo,
    prompt: values.prompt,
    data: JSON.stringify(values.data ?? {}),
    notes: values.notes ?? null,
    validation: stringifyJson(values.validation),
    blockedReason: values.blockedReason ?? null,
    projectId: values.projectId ?? null,
  })!;
  return parseTask(row);
}

export function updateTask(id: string, input: TaskUpdate) {
  const task = getTask(id);
  if (!task) {
    throw new Error(`Task with id ${id} does not exist`);
  }
  const merged = { ...task, ...input };
  const row = get<TaskDbRow>("tasks/update.sql", {
    id,
    status: merged.status,
    prompt: merged.prompt,
    data: JSON.stringify(merged.data ?? {}),
    notes: merged.notes ?? null,
    validation: stringifyJson(merged.validation),
    blockedReason: merged.blockedReason ?? null,
    projectId: merged.projectId ?? null,
  })!;
  return parseTask(row);
}

export function listTasks(): TasksRow[] {
  return all<TaskDbRow>("tasks/list.sql").map(parseTask);
}

export function deleteTask(id: string) {
  for (const subtask of listSubtasks(id)) deleteSubtask(subtask.id);
  return get<TaskDbRow>("tasks/delete.sql", { id }) !== undefined;
}

export function markTaskBlocked(id: string, reason: string) {
  return updateTask(id, {
    status: TaskStatus.blocked,
    blockedReason: reason,
  });
}

//
// ---- Subtasks ----
//
export function getSubtask(id: string) {
  const row = get<SubtaskDbRow>("subtasks/get.sql", { id });
  return row ? parseSubtask(row) : undefined;
}

export function listSubtasks(taskId: string): SubtasksRow[] {
  return all<SubtaskDbRow>("subtasks/list.sql", { taskId }).map(parseSubtask);
}

export function listSubtasksByStatus(taskId: string, status: string) {
  return all<SubtaskDbRow>("subtasks/listByStatus.sql", {
    taskId,
    status,
  }).map(parseSubtask);
}

export function listProposedSubtasks(taskId: string) {
  return listSubtasksByStatus(taskId, SubtaskStatus.proposed);
}

// ponytail: all subtasks across every task in one scan.
export function getSubtasksAll() {
  return all<SubtaskDbRow>("subtasks/listAll.sql").map(parseSubtask);
}

export function recomputeTaskStatus(taskId: string) {
  const task = getTask(taskId);
  // `blocked` is an explicit planning decision, never inferred from subtasks.
  if (task?.status === TaskStatus.blocked) {
    return TaskStatus.blocked;
  }

  const subtasks = listSubtasks(taskId);
  if (subtasks.length === 0) {
    return TaskStatus.todo;
  }

  const complete = new Set<string>([
    SubtaskStatus.done,
    SubtaskStatus.cancelled,
  ]);
  if (subtasks.every((subtask) => complete.has(subtask.status))) {
    return TaskStatus.done;
  }

  return TaskStatus["in-progress"];
}

export function syncTaskStatus(taskId: string) {
  const task = getTask(taskId);
  if (!task || task.status === TaskStatus.blocked) return task;
  return updateTask(taskId, { status: recomputeTaskStatus(taskId) });
}

export function getNextSubtask(taskId: string) {
  const row = get<SubtaskDbRow>("subtasks/nextTodo.sql", {
    taskId,
    status: SubtaskStatus.todo,
  });
  return row ? parseSubtask(row) : null;
}

export function createSubtask(values: NewSubtask) {
  try {
    if (values.schema) {
      parseTsSchema(values.schema);
    }
  } catch (e) {
    throw new Error(
      `TS schema provided in schema is incorrect. ${(e as Error).message}`,
    );
  }

  const next = get<{ order: number }>("subtasks/nextOrder.sql", {
    taskId: values.taskId,
  })!;

  const row = get<SubtaskDbRow>("subtasks/create.sql", {
    id: randomUUIDv7(),
    status: values.status ?? SubtaskStatus.todo,
    taskId: values.taskId,
    title: values.title,
    description: values.description,
    schema: values.schema ?? null,
    kind: values.kind ?? null,
    input: stringifyJson(values.input),
    output: stringifyJson(values.output),
    attempts: values.attempts ?? 0,
    error: values.error ?? null,
    order: values.order ?? next.order,
    workspace: stringifyJson(values.workspace),
  })!;

  return parseSubtask(row);
}

export function updateSubtask(id: string, input: SubtaskUpdate) {
  const subtask = getSubtask(id);
  if (!subtask) {
    throw new Error(`No subtask with id ${id}`);
  }
  const merged = { ...subtask, ...input };
  const row = get<SubtaskDbRow>("subtasks/update.sql", {
    id,
    status: merged.status,
    title: merged.title,
    description: merged.description,
    schema: merged.schema ?? null,
    kind: merged.kind ?? null,
    input: stringifyJson(merged.input),
    output: stringifyJson(merged.output),
    attempts: merged.attempts ?? 0,
    error: merged.error ?? null,
    order: merged.order,
    workspace: stringifyJson(merged.workspace),
  })!;

  syncTaskStatus(subtask.taskId);
  return parseSubtask(row);
}

export function promoteProposedSubtasks(taskId: string) {
  run("subtasks/setStatusByTask.sql", {
    taskId,
    fromStatus: SubtaskStatus.proposed,
    toStatus: SubtaskStatus.todo,
  });
  syncTaskStatus(taskId);
}

/** Reopen pending work for a replan. Done and cancelled rows stay untouched. */
export function reopenPendingSubtasks(taskId: string) {
  for (const from of [
    SubtaskStatus.todo,
    SubtaskStatus["in-progress"],
  ] as const) {
    run("subtasks/setStatusByTask.sql", {
      taskId,
      fromStatus: from,
      toStatus: SubtaskStatus.proposed,
    });
  }
  syncTaskStatus(taskId);
}

export function cancelSubtask(id: string, reason: string) {
  const subtask = getSubtask(id);
  const error = [subtask?.error, `Cancelled: ${reason}`]
    .filter(Boolean)
    .join("\n");
  return updateSubtask(id, {
    status: SubtaskStatus.cancelled,
    error,
  });
}

export function deleteSubtask(id: string) {
  return get<SubtaskDbRow>("subtasks/delete.sql", { id }) !== undefined;
}

//
// ---- Checks ----
//
export function recordTaskCheck(values: {
  taskId: string;
  subtaskId?: string | null;
  scope: "task" | "subtask";
  checkId: string;
  passed: boolean;
  details?: string;
}) {
  return get<TaskCheckRow>("task-checks/create.sql", {
    taskId: values.taskId,
    subtaskId: values.subtaskId ?? null,
    scope: values.scope,
    checkId: values.checkId,
    passed: values.passed ? 1 : 0,
    details: values.details ?? null,
  })!;
}

export function listTaskChecks(taskId: string): TaskCheckRow[] {
  return all<TaskCheckRow>("task-checks/list.sql", { taskId });
}

//
// ---- Projects ----
//

type ProjectDbRow = Omit<ProjectsRow, "data"> & { data: string | null };

function parseProject(row: ProjectDbRow): ProjectsRow {
  return { ...row, data: parseJson(row.data) ?? {} };
}

export function createProject(values: NewProject) {
  const row = get<ProjectDbRow>("projects/create.sql", {
    id: randomUUIDv7(),
    name: values.name,
    schema: values.schema ?? null,
    data: stringifyJson(values.data),
    status: "active",
  })!;
  return parseProject(row);
}

export function getProject(id: string) {
  const row = get<ProjectDbRow>("projects/get.sql", { id });
  return row ? parseProject(row) : undefined;
}

export function updateProject(id: string, input: ProjectUpdate) {
  const project = getProject(id);
  if (!project) throw new Error(`Project ${id} does not exist`);
  const merged = { ...project, ...input };
  const row = get<ProjectDbRow>("projects/update.sql", {
    id,
    name: merged.name,
    schema: merged.schema ?? null,
    data: stringifyJson(merged.data),
    status: merged.status,
  })!;
  return parseProject(row);
}

export function listProjects() {
  return all<ProjectDbRow>("projects/list.sql").map(parseProject);
}

export function deleteProject(id: string) {
  return get<ProjectDbRow>("projects/delete.sql", { id }) !== undefined;
}

export function listProjectTasks(projectId: string): TasksRow[] {
  return all<TaskDbRow>("tasks/listByProject.sql", { projectId }).map(parseTask);
}
