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
  input: unknown;
  output: unknown;
  attempts: number;
  error: string | null;
  createdAt: number;
  order: number;
  workspace?: string | string[] | null;
  /** Template rendered at worker runtime; `${workspace.path}` inserts live workspace data. */
  dataTemplate?: string | null;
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
  input?: unknown;
  output?: unknown;
  status?: string;
  attempts?: number;
  error?: string | null;
  order?: number;
  /** Workspace path(s) for scoped data access. */
  workspace?: string | string[] | null;
  /** Template rendered at worker runtime; `${workspace.path}` inserts live workspace data. */
  dataTemplate?: string | null;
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
    | "workspace"
    | "dataTemplate"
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