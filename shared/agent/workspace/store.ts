import type { SubtaskRecord, TaskRecord, WorkspaceEntry, WorkspacePath } from "./types";

const ROOT = Symbol("root");

/**
 * Resolve a dot/bracket path against a root object.
 *
 * ```ts
 * resolvePath(root, "tasks.research.output")
 * // → { target: root.tasks.research.output, keys: ["tasks","research","output"] }
 *
 * resolvePath(root, "tasks.research.subtasks[0].output")
 * // → { target: root.tasks.research.subtasks[0].output, keys: [...] }
 *
 * resolvePath(root, ".")
 * // → { target: root, keys: [] }
 * ```
 */
export function resolvePath(
  root: unknown,
  path: string,
): { target: unknown; keys: string[] } {
  if (path === "." || path === "") {
    return { target: root, keys: [] };
  }

  const keys: string[] = [];
  const re = /\.?([^.[]+|\[\d+\])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(path))) {
    let key = match[1]!;
    if (key.startsWith("[") && key.endsWith("]")) {
      key = key.slice(1, -1);
    }
    keys.push(key);
  }

  let current: unknown = root;
  for (const key of keys) {
    if (current == null) {
      throw new Error(
        `Workspace path "${path}" hits null/undefined at key "${key}"`,
      );
    }
    if (typeof current !== "object" || !(key in (current as Record<string, unknown>))) {
      throw new Error(
        `Workspace path "${path}" — key "${key}" not found in ${typeof current}`,
      );
    }
    current = (current as Record<string, unknown>)[key];
  }

  return { target: current, keys };
}

/**
 * Create a read-only Proxy that exposes a resolved workspace path as a plain
 * JS object. Property reads throw helpful errors on missing keys. Writes throw.
 */
export function createScopedProxy(
  target: unknown,
  scopePath: string,
): object {
  if (typeof target !== "object" || target === null) {
    // Scalar value — return it as-is; property access will fail naturally
    return target as object;
  }

  return new Proxy(target as object, {
    get(t, key) {
      if (typeof key !== "string") return Reflect.get(t, key);
      if (key === "then" || key === "toJSON" || key === "constructor") {
        return undefined;
      }
      if (!(key in t)) {
        const available = Object.keys(t).join(", ");
        throw new Error(
          `workspace.${key} is not available. ` +
          `Scope: "${scopePath}". Available keys: ${available || "(empty)"}`,
        );
      }
      return (t as Record<string, unknown>)[key];
    },
    set() {
      throw new Error(
        "Workspace is read-only. Use reportSubtaskResult to submit output.",
      );
    },
    has(t, key) {
      if (typeof key !== "string") return Reflect.has(t, key);
      return key in (t as Record<string, unknown>);
    },
    ownKeys(t) {
      return Reflect.ownKeys(t);
    },
    getOwnPropertyDescriptor(t, key) {
      return Reflect.getOwnPropertyDescriptor(t, key);
    },
  });
}

/**
 * Create a merged read-only Proxy that checks multiple targets in order.
 * Later targets override earlier ones on key conflict.
 */
export function createMergedProxy(
  targets: object[],
  scopePaths: string[],
): object {
  // Pre-compute the merged key set for error messages
  const mergedKeys = [...new Set(targets.flatMap((t) => Object.keys(t)))];

  return new Proxy(
    {},
    {
      get(_t, key) {
        if (typeof key !== "string") return undefined;
        if (key === "then" || key === "toJSON" || key === "constructor") {
          return undefined;
        }

        // Later paths override earlier ones on key conflict
        for (let i = targets.length - 1; i >= 0; i--) {
          const t = targets[i]!;
          if (key in t) {
            return (t as Record<string, unknown>)[key];
          }
        }

        throw new Error(
          `workspace.${key} is not available. ` +
          `Scope: [${scopePaths.join(", ")}]. Available keys: ${mergedKeys.join(", ") || "(empty)"}`,
        );
      },
      set() {
        throw new Error(
          "Workspace is read-only. Use reportSubtaskResult to submit output.",
        );
      },
      has(_t, key) {
        if (typeof key !== "string") return false;
        for (let i = targets.length - 1; i >= 0; i--) {
          if (key in targets[i]!) return true;
        }
        return false;
      },
      ownKeys() {
        return mergedKeys;
      },
      getOwnPropertyDescriptor() {
        return { enumerable: true, configurable: true };
      },
    },
  );
}

/**
 * In-memory workspace store with scoped Proxy views.
 *
 * - Holds typed entries in a Map
 * - Provides `createScope()` for read-only worker views
 * - Can serialize/deserialize for DB persistence
 */
export class WorkspaceStore {
  private entries = new Map<string, WorkspaceEntry>();
  /** The root JS object that the store manages. */
  private root: Record<string, unknown> = {};

  constructor(initialData?: Record<string, unknown>) {
    if (initialData) {
      for (const [key, value] of Object.entries(initialData)) {
        this.root[key] = value;
        this.entries.set(key, {
          value,
          type: typeof value === "object" ? "unknown" : typeof value,
        });
      }
    }
    // Ensure tasks namespace exists
    if (!this.root.tasks) {
      this.root.tasks = {};
    }
  }

  // ── Core read/write ──

  /** Read a value from the root workspace. */
  get(key: string): unknown {
    return this.root[key];
  }

  /** Write a value to the root workspace with type metadata. */
  set(key: string, value: unknown, type: string, producedBy?: string): void {
    this.root[key] = value;
    this.entries.set(key, { value, type, producedBy });
  }

  /** Check if a key exists at the root. */
  has(key: string): boolean {
    return key in this.root;
  }

  /** List all root-level keys. */
  keys(): string[] {
    return Object.keys(this.root);
  }

  // ── Task record management ──

  /** Initialize a task record in `tasks.{label}`. */
  initTask(label: string): void {
    const tasks = this.get("tasks") as Record<string, TaskRecord>;
    if (!tasks[label]) {
      tasks[label] = { summary: "", output: null, subtasks: [] };
    }
  }

  /** Append a completed subtask to `tasks.{label}.subtasks`. */
  pushSubtask(label: string, subtask: SubtaskRecord): void {
    const tasks = this.get("tasks") as Record<string, TaskRecord>;
    const task = tasks[label];
    if (!task) throw new Error(`Task "${label}" not initialized in workspace`);
    task.subtasks.push(subtask);
  }

  /** Set `tasks.{label}.output`. */
  setTaskOutput(label: string, output: unknown): void {
    const tasks = this.get("tasks") as Record<string, TaskRecord>;
    const task = tasks[label];
    if (!task) throw new Error(`Task "${label}" not initialized in workspace`);
    task.output = output;
  }

  /** Set `tasks.{label}.summary`. */
  setTaskSummary(label: string, summary: string): void {
    const tasks = this.get("tasks") as Record<string, TaskRecord>;
    const task = tasks[label];
    if (!task) throw new Error(`Task "${label}" not initialized in workspace`);
    task.summary = summary;
  }

  // ── Scoped views ──

  /**
   * Create a read-only scoped view for a worker.
   *
   * ```ts
   * store.createScope("tasks.research.output")
   * // → Proxy wrapping root.tasks.research.output, read-only
   *
   * store.createScope([ "tasks.research.output", "tasks.targetResearch.output" ])
   * // → merged Proxy covering both paths
   *
   * store.createScope(".")
   * // → full root, read-only
   * ```
   */
  createScope(path: WorkspacePath): object {
    if (Array.isArray(path)) {
      const resolved = path.map((p) => {
        const { target } = resolvePath(this.root, p);
        return target;
      });
      const objects = resolved.filter(
        (t): t is object => typeof t === "object" && t !== null,
      );
      return createMergedProxy(objects, path);
    }

    const { target } = resolvePath(this.root, path);
    return createScopedProxy(target, path);
  }

  // ── Preflight data ──

  /** Write preflight data for a task at `preflight.{label}`. */
  setPreflight(label: string, value: unknown): void {
    const preflight = (this.root.preflight ??= {}) as Record<string, unknown>;
    preflight[label] = value;
    this.entries.set(`preflight.${label}`, {
      value,
      type: typeof value === "object" ? "unknown" : typeof value,
      producedBy: "preflight",
    });
  }

  // ── Persistence ──

  /** Serialize typed entries for DB storage. */
  serialize(): Record<string, WorkspaceEntry> {
    const result: Record<string, WorkspaceEntry> = {};
    for (const [key, entry] of this.entries) {
      result[key] = entry;
    }
    return result;
  }

  /** Restore from serialized entries. */
  deserialize(data: Record<string, WorkspaceEntry>): void {
    for (const [key, entry] of Object.entries(data)) {
      this.root[key] = entry.value;
      this.entries.set(key, entry);
    }
  }

  /** Get the raw root object (for runner/tool use, not worker-facing). */
  getRoot(): Record<string, unknown> {
    return this.root;
  }
}
