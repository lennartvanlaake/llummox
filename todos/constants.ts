// Task lifecycle. A task is blocked only by an explicit planning decision.
export const TASK_STATUSES = ["todo", "in-progress", "done", "blocked"] as const;

export type TaskStatusType = (typeof TASK_STATUSES)[number];

export const TaskStatus = Object.fromEntries(
  TASK_STATUSES.map((v) => [v, v]),
) as {
  [K in TaskStatusType]: K;
};

// Subtask lifecycle. `proposed` and `failed`/`blocked` are local planning
// signals; they never imply that the parent task is blocked.
export const SUBTASK_STATUSES = [
  "proposed",
  "todo",
  "in-progress",
  "done",
  "blocked",
  "failed",
  "cancelled",
] as const;

export type SubtaskStatusType = (typeof SUBTASK_STATUSES)[number];

export const SubtaskStatus = Object.fromEntries(
  SUBTASK_STATUSES.map((v) => [v, v]),
) as {
  [K in SubtaskStatusType]: K;
};

export const TASK_EVENT_TYPES = [
  "task.created",
  "task.updated",
  "task.deleted",
  "subtask.created",
  "subtask.updated",
  "subtask.deleted",
  "project.created",
  "project.updated",
  "project.deleted",
] as const;

export type TaskEventType = (typeof TASK_EVENT_TYPES)[number];
