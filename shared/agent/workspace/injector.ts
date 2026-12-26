import type { TaskRecord, WorkspacePath } from "./types";
import { resolvePath, type WorkspaceStore } from "./store";

/**
 * Generate a system-prompt snippet describing the workspace scope.
 *
 * Example output:
 * ```
 * Workspace is scoped to "tasks.research.output".
 * type Workspace = {
 *   pages: Page[]
 *   layouts: Layout[]
 *   structures: Structure[]
 * }
 * ```
 */
export function renderScopeDeclaration(
  store: WorkspaceStore,
  path: WorkspacePath,
  taskLabel?: string,
): string {
  const lines: string[] = [];

  if (Array.isArray(path)) {
    lines.push(`Workspace scope: [${path.join(", ")}]`);
    for (const p of path) {
      const typeInfo = describePathType(store, p);
      if (typeInfo) {
        lines.push(`  "${p}" → ${typeInfo}`);
      }
    }
  } else if (path === ".") {
    lines.push("Workspace scope: full (read-only)");
    const taskNames = Object.keys(
      (store.getRoot().tasks ?? {}) as Record<string, TaskRecord>,
    );
    if (taskNames.length > 0) {
      lines.push(`Available tasks: ${taskNames.join(", ")}`);
      const tasks = (store.getRoot().tasks ?? {}) as Record<string, TaskRecord>;
      for (const name of taskNames) {
        const output = tasks[name]?.output;
        const typeInfo = output == null
          ? "no output yet"
          : output && typeof output === "object"
            ? describeObjectType(output as Record<string, unknown>)
            : typeof output;
        lines.push(`  tasks.${name}.output: ${typeInfo}`);
      }
    }
    const rootKeys = Object.keys(store.getRoot()).filter((k) => k !== "tasks");
    if (rootKeys.length > 0) {
      lines.push(`Project data keys: ${rootKeys.join(", ")}`);
    }
  } else {
    const typeInfo = describePathType(store, path);
    lines.push(`Workspace is scoped to "${path}".`);
    if (typeInfo) {
      lines.push(`Type: ${typeInfo}`);
    }
  }

  if (taskLabel) {
    lines.push(`Current task: "${taskLabel}"`);
  }

  return lines.join("\n");
}

/**
 * Try to describe the type at a workspace path by inspecting runtime shape.
 * Falls back to "unknown" if the path doesn't resolve.
 */
function describePathType(
  store: WorkspaceStore,
  path: string,
): string | null {
  try {
    const { target, keys } = resolvePath(store.getRoot(), path);

    // If it's a TaskRecord, describe its output type
    if (
      typeof target === "object" &&
      target !== null &&
      "output" in (target as Record<string, unknown>)
    ) {
      const output = (target as Record<string, unknown>).output;
      if (output && typeof output === "object") {
        return describeObjectType(output as Record<string, unknown>);
      }
    }

    if (typeof target === "object" && target !== null) {
      return describeObjectType(target as Record<string, unknown>);
    }

    return typeof target;
  } catch {
    return null;
  }
}

/** Build a TS-like type string from an object's keys and their JS types. */
function describeObjectType(obj: Record<string, unknown>): string {
  const props = Object.entries(obj).map(([key, value]) => {
    const tsType = jsToTsType(value);
    return `  ${key}: ${tsType}`;
  });
  return `{\n${props.join("\n")}\n}`;
}

function jsToTsType(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) {
    if (value.length === 0) return "unknown[]";
    const elemType = jsToTsType(value[0]);
    return `${elemType}[]`;
  }
  switch (typeof value) {
    case "string":
      return "string";
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "object":
      return describeObjectType(value as Record<string, unknown>);
    default:
      return "unknown";
  }
}
