import type { AnyTool } from "../core/types";
import { toJsName } from "./names";

export type ToolSource =
  | AnyTool
  | readonly AnyTool[]
  | Record<string, AnyTool>
  | (() => ToolSource | Promise<ToolSource>);

/**
 * Resolve tools, records of tools, and tool factories into a flat list.
 * A record key is used as a short JS-name hint: `{ updateTaskTool }` → `updateTask`.
 */
export async function collectTools(...sources: ToolSource[]): Promise<AnyTool[]> {
  const seenTools = new Set<AnyTool>();
  const byName = new Map<string, AnyTool>();
  const collected: AnyTool[] = [];

  const addTool = (tool: AnyTool, hint?: string) => {
    if (seenTools.has(tool)) {
      return;
    }
    if (byName.has(tool.name)) {
      throw new Error(`Duplicate tool name: ${JSON.stringify(tool.name)}`);
    }

    const annotated =
      hint && !tool.jsName
        ? { ...tool, jsName: toJsName(hint.replace(/Tool$/, "")) }
        : tool;

    seenTools.add(tool);
    byName.set(tool.name, annotated);
    collected.push(annotated);
  };

  const addSource = async (source: ToolSource, hint?: string): Promise<void> => {
    const resolved = typeof source === "function" ? await source() : source;

    if (isTool(resolved)) {
      addTool(resolved, hint);
      return;
    }
    if (Array.isArray(resolved)) {
      for (const tool of resolved) {
        addTool(tool, hint);
      }
      return;
    }
    for (const [key, tool] of Object.entries(
      resolved as Record<string, AnyTool>,
    )) {
      addTool(tool, key);
    }
  };

  for (const source of sources) {
    await addSource(source);
  }
  return collected;
}

function isTool(value: unknown): value is AnyTool {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as AnyTool).name === "string" &&
    typeof (value as AnyTool).execute === "function"
  );
}
