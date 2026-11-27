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
import { createTaskRunner, type TaskOutput, type TaskSpec } from "../todos/doTask";
import { logger } from "../shared/utils";
import { eleventyBuildCheck, filesReportedCheck, researchPagesCheck } from "./checks";
import { buildSchema, scoutSchema } from "./schemas";

type TaskPreset = Omit<TaskSpec, "prompt" | "input">;

function checkFailures(output: TaskOutput) {
  return output.checks
    .filter((check) => !check.passed)
    .map((check) => `${check.checkId}: ${check.details ?? "failed"}`)
    .join("\n");
}

export async function plan(state: MainStateTypeOut) {
  setupTodosDb(state.db);
  setupRagDb(state.db);

  const tree = JSON.stringify(await getTree(state.originDir));
  const ragTool = await initRagTool(state.db, [
    { dir: `${import.meta.dir}/knowledge/sveltia`, subject: "sveltia" },
  ]);

  const runTask = createTaskRunner(new LlamaClient(), {
    cwd: state.targetDir,
    maxSubtasks: 40,
    maxReplans: 8,
    replanEvery: 6,
  });

  const researchTask: TaskPreset = {
    cwd: state.originDir,
    schema: scoutSchema,
    kinds: ["page-analysis", "structure-analysis"],
    checks: [researchPagesCheck],
    maxSubtasks: 30,
    maxReplans: 6,
    replanEvery: 6,
    worker: {
      cwd: state.originDir,
      tools: [ragTool, readTool, searchTool],
      systemPromptAppend: `The directory tree is: ${tree}. Analyse HTML files for navigation and content.
Avoid reading raw HTML fully: use read with mode="filtered_html". Add selector (for example "nav, main, article") to focus on elements.`,
    },
    decomposer: {
      systemPromptAppend: `For page-analysis subtasks, use a report schema like:
type Schema = { url: string, title: string, description: string, navigation: string[] }
For structure-analysis subtasks, report layouts, structures or page groups as structured JSON.
Never pass the whole directory tree into a subtask input; pass only the file paths or data it needs.`,
    },
    merger: {
      systemPromptAppend:
        "The result must describe layouts, repeated content structures and pages for an Eleventy + Sveltia rebuild.",
    },
  };

  const buildTask: TaskPreset = {
    cwd: state.targetDir,
    schema: buildSchema,
    kinds: ["page", "post", "author", "layout", "config"],
    checks: [filesReportedCheck, eleventyBuildCheck],
    maxSubtasks: 40,
    maxReplans: 8,
    replanEvery: 5,
    worker: {
      cwd: state.targetDir,
      tools: [ragTool, applyTool, bashTool, readTool, searchTool],
      systemPromptAppend: `You are an expert Eleventy developer. Prefer apply with replace_definition or replace over overwrite.
Use read mode="filtered_html" to inspect large HTML files. Follow the target project's AGENTS.md.
The source tree is:
${tree}`,
    },
    decomposer: {
      systemPromptAppend: `Coder subtasks must report a schema like:
type Schema = { files: string[], notes: string }
The files array must name every file written or changed. Keep Markdown content plain; do not add Nunjucks, Liquid or client-side JavaScript.
Use the Eleventy content model: pages/*.md, posts/*.md, authors/*.md,
authors/authors.11tydata.js, pages/pages.11tydata.js, posts/posts.11tydata.js,
_data/settings.yml, admin/config.yml, _includes/layouts/, _includes/components/, and _includes/assets/css/site.css.`,
    },
    merger: {
      systemPromptAppend:
        "Merge the generated file reports into one build report. Do not claim files that no subtask reported.",
    },
  };

  const buildRepairTask: TaskPreset = {
    ...buildTask,
    maxSubtasks: 30,
    worker: {
      ...buildTask.worker,
      systemPromptAppend: `Fix the failing build incrementally. Prefer apply with replace_definition or replace.
The source tree is: ${tree}`,
    },
    decomposer: {
      systemPromptAppend: `Create repair subtasks from the exact check failures. Each subtask must report:
type Schema = { files: string[], notes: string }`,
    },
  };

  const research = await runTask({
    ...researchTask,
    prompt: `We are creating a website with Eleventy and Sveltia (Sveltia docs are in the knowledge tool) that mirrors the content and layout of an existing website.
Your job is to get the information needed to plan this project.
The website is downloaded to ${state.originDir}. Its directory tree is:
${tree}

EXCLUSIVELY look at files in this tree; assume it is complete. Ignore css, links and js for now.
Produce a layout, structure and page inventory suitable for the result schema.`,
    input: { originDir: state.originDir, tree },
  });

  if (research.blocked) {
    logger.error(`Research blocked: ${research.blockedReason}`);
    return;
  }

  if (!research.checksSucceeded) {
    logger.error(`Research checks failed:\n${checkFailures(research)}`);
    return;
  }

  logger.info(`Research passed: ${research.taskId}`);

  const build = await runTask({
    ...buildTask,
    prompt: `Build the Eleventy + Sveltia website at ${state.targetDir} from the research data and the downloaded source at ${state.originDir}.
Replace the starter content. Follow AGENTS.md in the target project.
Use Markdown content in pages/, posts/ and authors/; use _data/settings.yml for site settings and admin/config.yml for Sveltia.
Use TSX layouts and components in _includes/. Keep existing layouts and styling unless content requires a change.
Expected output: a working Eleventy website with Sveltia CMS at ${state.targetDir} displaying the original website's content.`,
    input: research.data,
  });

  if (build.blocked) {
    logger.error(`Build blocked: ${build.blockedReason}`);
    return;
  }

  if (build.checksSucceeded) {
    logger.info(`Build passed: ${build.taskId}`);
    return;
  }

  const repair = await runTask({
    ...buildRepairTask,
    prompt: `The build task failed its checks:
${checkFailures(build)}

Repair the Eleventy + Sveltia website at ${state.targetDir}. Keep the CMS and content structure intact.
Follow the target project's AGENTS.md.
Use the source at ${state.originDir} for content. Return a build report with the files you changed.`,
    input: build.data,
  });

  if (repair.blocked) {
    logger.error(`Build repair blocked: ${repair.blockedReason}`);
    return;
  }

  if (!repair.checksSucceeded) {
    logger.error(`Build repair checks failed:\n${checkFailures(repair)}`);
    return;
  }

  logger.info(`Build repair passed: ${repair.taskId}`);
}
