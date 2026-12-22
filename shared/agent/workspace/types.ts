/** A value stored in the workspace with its type metadata. */
export type WorkspaceEntry = {
  value: unknown;
  /** TS type string, e.g. `type Schema = { pages: Page[] }` */
  type: string;
  /** Which task label produced this entry */
  producedBy?: string;
};

/** Mirrors a completed subtask inside a TaskRecord. */
export type SubtaskRecord = {
  id: string;
  title: string;
  kind: string;
  output: unknown;
  error?: string;
};

/** Common interface for every task in `workspace.tasks.{label}`. */
export type TaskRecord = {
  /** LLM-generated plaintext summary (1-3 sentences). */
  summary: string;
  /** The task's final structured output, typed per its schema. */
  output: unknown;
  /** Completed subtasks in execution order. */
  subtasks: SubtaskRecord[];
};

/**
 * Shape of the root workspace object.
 *
 * ```ts
 * workspace = {
 *   originDir: "/path",          // project-level data
 *   tasks: {
 *     research: {                // TaskRecord
 *       summary: "...",
 *       output: { pages: [...] },
 *       subtasks: [...]
 *     }
 *   }
 * }
 * ```
 */
export type WorkspaceRoot = {
  tasks: Record<string, TaskRecord>;
  /** Arbitrary project-level data keys. */
  [key: string]: unknown;
};

/**
 * How a subtask declares its workspace access.
 * - `string` — single path, e.g. `"tasks.research.output"`
 * - `string[]` — merged view of multiple paths
 * - `"."` — full root workspace
 */
export type WorkspacePath = string | string[];

/** Options for creating a scoped workspace view. */
export type ScopedViewOptions = {
  /** Path(s) into the root workspace. */
  path: WorkspacePath;
  /** Task label for permission checking (optional). */
  taskLabel?: string;
};

/** Result of resolving a path against the root. */
export type ResolvedPath = {
  target: unknown;
  path: string;
  keys: string[];
};
