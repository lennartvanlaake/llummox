import type { TaskEventType } from "./constants.ts";

export type TasksRow = {
  id: string;
  status: string;
  prompt: string;
  data: unknown;
  notes: string | null;
  validation: unknown | null;
  blockedReason: string | null;
  projectId: string | null;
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
  /** JS object literal string with literals and ${workspace...} references. */
  input: string | null;
  /** TS declaration string, e.g. `declare const data: { city: string }`. */
  inputSchema: string | null;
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
  projectId?: string | null;
};

export type TaskUpdate = Partial<
  Pick<
    TasksRow,
    "status" | "prompt" | "data" | "notes" | "validation" | "blockedReason" | "projectId"
  >
>;

export type NewSubtask = {
  taskId: string;
  title: string;
  description: string;
  schema?: string | null;
  kind?: string | null;
  input?: string | null;
  inputSchema?: string | null;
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
    | "inputSchema"
    | "output"
    | "attempts"
    | "error"
    | "order"
  >
>;

//
// ---- Projects ----
//

export type ProjectsRow = {
  id: string;
  name: string;
  schema: string | null;
  data: unknown;
  status: string;
  createdAt: number;
};

export type NewProject = {
  name: string;
  schema?: string | null;
  data?: unknown;
};

export type ProjectUpdate = Partial<
  Pick<ProjectsRow, "name" | "schema" | "data" | "status">
>;