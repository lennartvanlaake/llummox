import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CheckOutcome, TaskCheck } from "../todos/task/run";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export const researchPagesCheck: TaskCheck = {
  id: "research-pages-present",
  scope: "task",
  run: ({ data }): CheckOutcome => {
    const pages = asRecord(data)?.pages;
    if (!Array.isArray(pages) || pages.length === 0) {
      return {
        passed: false,
        details: "Merged research data has no non-empty pages array.",
      };
    }
    const bad = pages.filter((page) => {
      const row = asRecord(page);
      return !row || typeof row.title !== "string" || typeof row.url !== "string";
    });
    return bad.length === 0
      ? { passed: true, details: `${pages.length} pages` }
      : {
          passed: false,
          details: `${bad.length} pages are missing title/url.`,
        };
  },
};

export const filesReportedCheck: TaskCheck = {
  id: "subtask-files-reported",
  scope: "subtask",
  kinds: ["page", "post", "author", "layout", "config"],
  run: ({ output }): CheckOutcome => {
    const files = asRecord(output)?.files;
    return Array.isArray(files) && files.length > 0
      ? { passed: true, details: `${files.length} files reported` }
      : {
          passed: false,
          details:
            "Result must include files: string[] naming what was written or changed.",
        };
  },
};

async function runCommand(
  command: string[],
  cwd: string,
  timeoutMs = 120_000,
): Promise<CheckOutcome> {
  try {
    const proc = Bun.spawn(command, {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    const output = [stdout, stderr].filter(Boolean).join("\n").trim();
    return {
      passed: code === 0,
      details:
        code === 0
          ? `${command.join(" ")} passed`
          : `${command.join(" ")} exited ${code}\n${output.slice(-4000)}`,
    };
  } catch (error) {
    return {
      passed: false,
      details: `${command.join(" ")} failed: ${(error as Error).message}`,
    };
  }
}

export const eleventyBuildCheck: TaskCheck = {
  id: "eleventy-build",
  scope: "task",
  run: async ({ cwd }) => {
    if (!existsSync(join(cwd, "package.json"))) {
      return { passed: false, details: `No package.json in ${cwd}` };
    }

    if (!existsSync(join(cwd, "node_modules"))) {
      const install = existsSync(join(cwd, "bun.lock"))
        ? ["bun", "install"]
        : ["npm", "install"];
      const installed = await runCommand(install, cwd, 240_000);
      if (!installed.passed) return installed;
    }

    const build = await runCommand(["bun", "run", "build"], cwd, 240_000);
    if (!build.passed) return build;

    const typecheck = await runCommand(
      ["bun", "run", "typecheck"],
      cwd,
      240_000,
    );
    if (!typecheck.passed) return typecheck;

    const missing = [
      join("_site", "index.html"),
      join("_site", "admin", "config.yml"),
    ].filter((path) => !existsSync(join(cwd, path)));
    if (missing.length > 0) {
      return {
        passed: false,
        details: `Build passed but expected output is missing: ${missing.join(", ")}`,
      };
    }

    return {
      passed: true,
      details: "Eleventy build, typecheck and expected output passed.",
    };
  },
};
