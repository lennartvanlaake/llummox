import type { TaskEventType } from "./constants.ts";

export type TasksRow = {
  id: string;
  status: string;
  prompt: string;
  data: unknown;
  notes: string | null;
  validation: unknown | null;
  blockedReason: string | null;
  createdAt: number;
};

export type SubtasksRow = {
  id: string;
  status: string;
  taskId: string;
  title: string;
  description: string;
  schema: string | null;
  kind: string | null;
  input: unknown;
  output: unknown;
  attempts: number;
  error: string | null;
  createdAt: number;
  order: number;
};

export type TaskEventRow = {
  id: number;
  taskId: string;
  type: TaskEventType;
  createdAt: number;
};

export type TaskCheckRow = {
  id: number;
  taskId: string;
  subtaskId: string | null;
  scope: "task" | "subtask";
  checkId: string;
  passed: number;
  details: string | null;
  createdAt: number;
};

export type NewTask = {
  prompt: string;
  data?: unknown;
  notes?: string | null;
  validation?: unknown;
  blockedReason?: string | null;
};

export type TaskUpdate = Partial<
  Pick<
    TasksRow,
    "status" | "prompt" | "data" | "notes" | "validation" | "blockedReason"
  >
>;

export type NewSubtask = {
  taskId: string;
  title: string;
  description: string;
  schema?: string | null;
  kind?: string | null;
  input?: unknown;
  output?: unknown;
  status?: string;
  attempts?: number;
  error?: string | null;
  order?: number;
};

export type SubtaskUpdate = Partial<
  Pick<
    SubtasksRow,
    | "status"
    | "title"
    | "description"
    | "schema"
    | "kind"
    | "input"
    | "output"
    | "attempts"
    | "error"
    | "order"
  >
>;
