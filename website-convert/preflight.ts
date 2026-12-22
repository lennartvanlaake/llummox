import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { structured } from "../shared/agent/core/structured";
import type { ChatClient } from "../shared/agent/core/types";

type FileGroup = {
  pattern: string;
  directory: string;
  count: number;
  totalBytes: number;
};

type PreflightEntry = {
  path: string;
  count: number;
  combinedSize: string;
  keyFile?: string;
  children?: PreflightEntry[];
};

export type PreflightSummary = {
  tree: PreflightEntry[];
  summary: string;
};

/**
 * Cluster files by directory and heuristic pattern (strip trailing digits).
 * Returns groups capped at 300; overflow collapsed to "other/".
 */
function groupFiles(originDir: string): FileGroup[] {
  const groups = new Map<string, FileGroup>();
  const dirs = new Set<string>();

  const SKIP_DIRS = new Set([
    "node_modules",
    ".git",
    ".svn",
    "__pycache__",
    ".cache",
    "node-compile-cache",
  ]);

  function walk(dir: string) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (SKIP_DIRS.has(name)) continue;
      const full = join(dir, name);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      if (!st.isFile()) continue;

      const relDir = relative(originDir, dir) || ".";
      dirs.add(relDir);

      // Heuristic: strip trailing digits/dashes for pattern
      const ext = name.includes(".") ? `.${name.split(".").pop()!}` : "";
      const base = ext ? name.slice(0, -ext.length) : name;
      const stem = base.replace(/[-_\s]?\d+$/g, "");
      const pattern = stem === base ? name : `${stem}*${ext}`;

      const key = `${relDir}/${pattern}`;
      const existing = groups.get(key);
      if (existing) {
        existing.count++;
        existing.totalBytes += st.size;
      } else {
        groups.set(key, {
          pattern,
          directory: relDir,
          count: 1,
          totalBytes: st.size,
        });
      }
    }
  }

  walk(originDir);

  const all = [...groups.values()].sort(
    (a, b) => b.totalBytes - a.totalBytes,
  );

  if (all.length <= 300) return all;

  // collapse overflow
  const overflow = all.slice(300);
  const collapsed: FileGroup = {
    pattern: "other/",
    directory: ".",
    count: overflow.reduce((s, g) => s + g.count, 0),
    totalBytes: overflow.reduce((s, g) => s + g.totalBytes, 0),
  };
  return [...all.slice(0, 300), collapsed];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}K`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}M`;
}

const PREFLIGHT_SCHEMA = {
  type: "object",
  properties: {
    tree: {
      type: "array",
      items: {
        type: "object",
        properties: {
          path: { type: "string" },
          count: { type: "number" },
          combinedSize: { type: "string" },
          keyFile: { type: "string" },
          children: {
            type: "array",
            items: { $ref: "#" },
          },
        },
        required: ["path", "count", "combinedSize"],
      },
    },
    summary: { type: "string" },
  },
  required: ["tree", "summary"],
} as const;

function buildPrompt(groups: FileGroup[]): string {
  const list = groups
    .map((g) => `${g.directory}/${g.pattern} — ${g.count} files, ${formatBytes(g.totalBytes)}`)
    .join("\n");

  return `You are surveying a downloaded website. Here are file groups detected in the project:

${list}

Produce a compact tree that merges related groups and nests them by directory. Rules:
- Single files (count=1) with distinct purpose (index.html, config files) should be listed on their own line with the full filename as path.
- Groups of files that clearly belong together (e.g. article_01.html – article_200.html) should stay grouped with a wildcard pattern.
- Directories that only contain groups should become tree nodes with children.
- For each entry, pick a representative keyFile (e.g. "person_1.html" for "person_*.html") so a researcher can sample it.
- totalSize must be a human string like "4.2K", "1.5M".

Output a tree showing the structure at a glance, and a short summary paragraph for prompt injection.`;
}

export async function runPreflight(
  client: ChatClient,
  originDir: string,
): Promise<PreflightSummary> {
  const groups = groupFiles(originDir);
  const prompt = buildPrompt(groups);

  const result = await structured<PreflightSummary>({
    client,
    schema: PREFLIGHT_SCHEMA,
    prompt,
    system:
      "You are a technical surveyor. Output only the requested JSON. Be concise.",
  });

  return result;
}