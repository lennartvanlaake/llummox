import type { TaskStatusType } from "../../constants.ts";
import {
  getSubtasksAll,
  getTask,
  listSubtasks,
  listTasks,
} from "../../crud.ts";
import type { SubtasksRow, TasksRow } from "../../types.ts";

export type Lane = {
  status: TaskStatusType;
  label: string;
  subtasks: SubtasksRow[];
};

export type TaskView = {
  task: TasksRow;
  lanes: Lane[];
  total: number;
  done: number;
};

const STATUS_LABELS: Record<string, string> = {
  proposed: "Proposed",
  todo: "To do",
  "in-progress": "In progress",
  blocked: "Blocked",
  failed: "Failed",
  cancelled: "Cancelled",
  done: "Done",
};

const LANE_ORDER: readonly TaskStatusType[] = [
  "todo",
  "in-progress",
  "blocked",
  "done",
];

const LANE_MEMBERS: Record<TaskStatusType, readonly string[]> = {
  todo: ["proposed", "todo"],
  "in-progress": ["in-progress"],
  blocked: ["blocked", "failed"],
  done: ["done", "cancelled"],
};

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

export function buildTaskView(
  task: TasksRow,
  subtasks: SubtasksRow[],
): TaskView {
  const own = [...subtasks].sort((a, b) => a.order - b.order);
  return {
    task,
    lanes: LANE_ORDER.map((status) => ({
      status,
      label: STATUS_LABELS[status] ?? status,
      subtasks: own.filter((subtask) =>
        LANE_MEMBERS[status].includes(subtask.status),
      ),
    })),
    total: own.length,
    done: own.filter((subtask) => subtask.status === "done").length,
  };
}

export function buildTaskViews(
  tasks: TasksRow[],
  subtasks: SubtasksRow[],
): TaskView[] {
  const byTask = new Map<string, SubtasksRow[]>();
  for (const subtask of subtasks) {
    const list = byTask.get(subtask.taskId);
    if (list) list.push(subtask);
    else byTask.set(subtask.taskId, [subtask]);
  }

  // ponytail: UUIDv7 ids are time-ordered, so newest tasks sort first without
  // a second query; use createdAt if ids ever stop being UUIDv7.
  return [...tasks]
    .sort((a, b) => b.id.localeCompare(a.id))
    .map((task) => buildTaskView(task, byTask.get(task.id) ?? []));
}

export function loadTasks(): TaskView[] {
  return buildTaskViews(listTasks(), getSubtasksAll());
}

export function loadTask(taskId: string): TaskView | undefined {
  const task = getTask(taskId);
  if (!task) return undefined;
  return buildTaskView(task, listSubtasks(taskId));
}

export function hasTasks(): boolean {
  return listTasks().length > 0;
}
