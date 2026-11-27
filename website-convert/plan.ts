import { getTree } from "../shared/scout/functions";
import type { MainStateTypeOut } from ".";
import { LlamaClient } from "../shared/agent/core/llama";
import { initRagTool } from "../rag/tools";
import {
  applyTool,
  bashTool,
  readTool,
  searchTool,
} from "../shared/agent/tools";
import { setupDatabase as setupRagDb } from "../rag/db";
import { setupDatabase as setupTodosDb } from "../todos/db";
import { astroBuildCheck, filesReportedCheck, researchPagesCheck } from "./checks";
import { doTask, type TaskOutput } from "./doTask";
import { buildSchema, scoutSchema } from "./schemas";

function checkFailures(output: TaskOutput) {
  return output.checks
    .filter((check) => !check.passed)
    .map((check) => `${check.checkId}: ${check.details ?? "failed"}`)
    .join("\n");
}

export async function plan(state: MainStateTypeOut) {
  setupTodosDb(state.db);
  setupRagDb(state.db);

  const client = new LlamaClient();
  const tree = JSON.stringify(await getTree(state.originDir));

  const ragTool = await initRagTool(state.db, [
    { dir: `${import.meta.dir}/knowledge/astro`, subject: "astro" },
    { dir: `${import.meta.dir}/knowledge/sveltia`, subject: "sveltia" },
  ]);

  const research = await doTask({
    client,
    cwd: state.originDir,
    prompt: `We are creating a website with Astro and Sveltia (docs in the knowledge tool) that mirrors the content and layout of an existing website.
Your job is to get the information needed to plan this project.
The website is downloaded to ${state.originDir}. Its directory tree is:
${tree}

EXCLUSIVELY look at files in this tree; assume it is complete. Ignore css, links and js for now.
Produce a structure and page inventory suitable for the result schema.`,
    input: { originDir: state.originDir, tree },
    schema: scoutSchema,
    kinds: ["page-analysis", "structure-analysis"],
    checks: [researchPagesCheck],
    replanEvery: 6,
    maxSubtasks: 30,
    maxReplans: 6,
    worker: {
      cwd: state.originDir,
      tools: [ragTool, readTool, searchTool],
      systemPromptAppend: `The directory tree is: ${tree}. Analyse HTML files for navigation and content.
Avoid reading raw HTML fully: use read with mode="filtered_html". Add selector (for example "nav, main, article") to focus on elements.`,
    },
    decomposer: {
      systemPromptAppend: `For page-analysis subtasks, use a report schema like:
type Schema = { url: string, title: string, description: string, navigation: string[] }
For structure-analysis subtasks, report templates, structures or page groups as structured JSON.
Never pass the whole directory tree into a subtask input; pass only the file paths or data it needs.`,
    },
    merger: {
      systemPromptAppend: `The result must describe templates, structures and pages for an Astro + Sveltia rebuild.`,
    },
  });

  if (research.blocked) return research;

  let researchData = research.data;
  if (!research.checksSucceeded) {
    const repaired = await doTask({
      client,
      cwd: state.originDir,
      prompt: `The research task failed its checks:
${checkFailures(research)}

Repair the research data. Re-examine the downloaded site at ${state.originDir} as needed.
Return data that satisfies the result schema and the checks.`,
      input: research.data,
      schema: scoutSchema,
      kinds: ["page-analysis", "structure-analysis"],
      checks: [researchPagesCheck],
      replanEvery: 6,
      maxSubtasks: 30,
      maxReplans: 6,
      worker: {
        cwd: state.originDir,
        tools: [ragTool, readTool, searchTool],
        systemPromptAppend: `Use read with mode="filtered_html" and selectors. The tree is: ${tree}.`,
      },
      decomposer: {
        systemPromptAppend:
          "Repair only the missing or invalid research data. Do not repeat completed pages.",
      },
    });
    if (repaired.blocked || !repaired.checksSucceeded) return repaired;
    researchData = repaired.data;
  }

  const build = await doTask({
    client,
    cwd: state.targetDir,
    prompt: `Build the Astro + Sveltia website at ${state.targetDir} from the research data and the downloaded source at ${state.originDir}.
Replace the template content. Use pages.json for pages. Use custom collections for repeating elements such as people and links.
Ignore layout, styling and js interactions unless needed for content.
Expected output: a working Astro website with Sveltia CMS at ${state.targetDir} displaying the original website's content.`,
    input: researchData,
    schema: buildSchema,
    kinds: ["page", "content", "config"],
    checks: [filesReportedCheck, astroBuildCheck],
    replanEvery: 5,
    maxSubtasks: 40,
    maxReplans: 8,
    worker: {
      cwd: state.targetDir,
      tools: [ragTool, applyTool, bashTool, readTool, searchTool],
      systemPromptAppend: `You are an expert web developer. Prefer apply with replace_definition or replace over overwrite.
Use read mode="filtered_html" to inspect large HTML files. The source tree is:
${tree}`,
    },
    decomposer: {
      systemPromptAppend: `Coder subtasks must report a schema like:
type Schema = { files: string[], notes: string }
The files array must name every file written or changed. One subtask should cover one page, one content collection, or one config change.`,
    },
    merger: {
      systemPromptAppend:
        "Merge the generated file reports into one build report. Do not claim files that no subtask reported.",
    },
  });

  if (build.blocked || build.checksSucceeded) return build;

  return doTask({
    client,
    cwd: state.targetDir,
    prompt: `The build task failed its checks:
${checkFailures(build)}

Repair the Astro + Sveltia website at ${state.targetDir}. Keep the CMS and page structure intact.
Use the source at ${state.originDir} for content. Return a build report with the files you changed.`,
    input: build.data,
    schema: buildSchema,
    kinds: ["page", "content", "config"],
    checks: [filesReportedCheck, astroBuildCheck],
    replanEvery: 5,
    maxSubtasks: 30,
    maxReplans: 8,
    worker: {
      cwd: state.targetDir,
      tools: [ragTool, applyTool, bashTool, readTool, searchTool],
      systemPromptAppend: `Fix the failing build incrementally. Prefer apply with replace_definition or replace.
The source tree is: ${tree}`,
    },
    decomposer: {
      systemPromptAppend: `Create repair subtasks from the exact check failures. Each subtask must report:
type Schema = { files: string[], notes: string }`,
    },
  });
}
