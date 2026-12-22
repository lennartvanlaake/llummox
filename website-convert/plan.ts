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
import { setupSharedDb } from "../shared/db/db";
import { createTaskRunner, type TaskOutput, type TaskSpec } from "../todos/task/run";
import { createProject, listProjects, listProjectTasks } from "../todos/crud";
import { runProject } from "../todos/project.runner";
import { logger } from "../shared/utils";
import { eleventyBuildCheck, filesReportedCheck, researchPagesCheck } from "./checks";
import { buildSchema, codeScout, scoutSchema } from "./schemas";

type TaskPreset = Omit<TaskSpec, "prompt" | "input"> & { label?: string };

function checkFailures(output: TaskOutput) {
  return output.checks
    .filter((check) => !check.passed)
    .map((check) => `${check.checkId}: ${check.details ?? "failed"}`)
    .join("\n");
}

export async function plan(state: MainStateTypeOut) {
  const conn = setupTodosDb(state.db);
  setupSharedDb(conn);
  setupRagDb(state.db);

  // If resuming from a checkpoint, discover completed tasks from the DB
  const completedFromDb = new Set(state.completedTasks ?? []);
  if (completedFromDb.size === 0) {
    const existing = listProjects().find(p => p.name === "website-migration");
    if (existing) {
      const tasks = listProjectTasks(existing.id);
      for (const t of tasks) {
        if (t.status === "done") {
          if (t.prompt.includes("research the structure of the starter template")) {
            completedFromDb.add("targetResearch");
          } else if (t.prompt.includes("information needed to plan")) {
            completedFromDb.add("research");
          } else if (t.prompt.includes("Build the Eleventy")) {
            completedFromDb.add("build");
          } else if (t.prompt.includes("build task failed")) {
            completedFromDb.add("repair");
          }
        }
      }
    }
  }

  const originTree = JSON.stringify(await getTree(state.originDir));
  const targetTree = JSON.stringify(await getTree(state.targetDir));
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
    label: "research",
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
      //TODO change this - filtered html should auto-filter for, not require list of tags
      systemPromptAppend: `The directory tree is: ${originTree}. Analyse HTML files for navigation and content.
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

  const targetResearchTask: TaskPreset = {
    label: "targetResearch",
    cwd: state.targetDir,
    schema: codeScout,
    kinds: ["research"],
    checks: [],
    maxSubtasks: 30,
    maxReplans: 6,
    replanEvery: 6,
    worker: {
      cwd: state.targetDir,
      tools: [ragTool, readTool, searchTool],
      //TODO change this - filtered html should auto-filter for, not require list of tags
      systemPromptAppend: `This directory is a template for an 11ty + Sveltia site. Research its content to create a plan for replacing the website content of the starter template with the content of the website researched in the previous task`,
    },
    decomposer: {
      systemPromptAppend: `Make subtasks for `,
    },
    merger: {
      systemPromptAppend:
        "The result must describe all  information needed to plan a migration from the orignal website to the target repo",
    },
  };

  const buildTask: TaskPreset = {
    label: "build",
    cwd: state.targetDir,
    schema: buildSchema,
    kinds: ["page", "post", "author", "layout", "config"],
    checks: [filesReportedCheck, eleventyBuildCheck],
    maxSubtasks: 40,
    maxReplans: 8,
    replanEvery: 5,
    worker: {
      cwd: state.projectDir,
      tools: [ragTool, applyTool, readTool, searchTool],
      // tools: [ragTool, applyTool, bashTool, readTool, searchTool],
      systemPromptAppend: `You are an expert Eleventy developer. Prefer apply with replace_definition or replace over overwrite. Follow the target project's AGENTS.md.
The source tree is:
${originTree}`,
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
    label: "repair",
    ...buildTask,
    maxSubtasks: 30,
    worker: {
      ...buildTask.worker,
      systemPromptAppend: `Fix the failing build incrementally. Prefer apply with replace_definition or replace.
The source tree is: ${originTree}`,
    },
    decomposer: {
      systemPromptAppend: `Create repair subtasks from the exact check failures. Each subtask must report:
type Schema = { files: string[], notes: string }`,
    },
  };

  const project = createProject({
    name: "website-migration",
    data: { originDir: state.originDir, tree: originTree, targetTree },
  });
  logger.info(`Project created: ${project.id}`);

  await runProject(runTask, project.id, async function* () {
    if (!completedFromDb.has("research")) {
      const research = yield {
        ...researchTask,
        prompt: `We are creating a website with Eleventy and Sveltia (Sveltia docs are in the knowledge tool) that mirrors the content and layout of an existing website.
Your job is to get the information needed to plan this project.
The website is downloaded to ${state.originDir}. Its directory tree is:
${originTree}

EXCLUSIVELY look at files in this tree; assume it is complete. Ignore css, links and js for now.
Produce a layout, structure and page inventory suitable for the result schema.`,
        input: { originDir: state.originDir, tree: originTree },
      };

      if (research.blocked) {
        logger.error(`Research blocked: ${research.blockedReason}`);
        return;
      }

      if (!research.checksSucceeded) {
        logger.error(`Research checks failed:\n${checkFailures(research)}`);
        return;
      }

      logger.info(`Research passed: ${research.taskId}`);

      if (state.runUntil === "research") {
        logger.info(`Checkpoint: stopped after research`);
        return;
      }
    } else {
      logger.info(`Skipping research (resumed from checkpoint)`);
    }

    if (!completedFromDb.has("targetResearch")) {
      const researchTarget = yield {
        ...targetResearchTask,
        prompt: `Research the structure of the starter template at ${state.targetDir}. The input contains the analysis of the site we are migrating towards this template. The target dir has the following structure: ${targetTree}. Return observations and a plan.`,
      };

      if (researchTarget.blocked) {
        logger.error(`Research target blocked: ${researchTarget.blockedReason}`);
        return;
      }

      logger.info(`Research target passed: ${researchTarget.taskId}`);

      if (state.runUntil === "targetResearch") {
        logger.info(`Checkpoint: stopped after targetResearch`);
        return;
      }
    } else {
      logger.info(`Skipping targetResearch (resumed from checkpoint)`);
    }

    if (!completedFromDb.has("build")) {
      const build = yield {
        ...buildTask,
        prompt: `Build the Eleventy + Sveltia website at ${state.targetDir} from the research data and the downloaded source at ${state.originDir}.
Replace the starter content. Follow AGENTS.md in the target project.
Use Markdown content in pages/, posts/ and authors/; use _data/settings.yml for site settings and admin/config.yml for Sveltia.
Use TSX layouts and components in _includes/. Keep existing layouts and styling unless content requires a change.
Expected output: a working Eleventy website with Sveltia CMS at ${state.targetDir} displaying the original website's content.`,
      };

      if (build.blocked) {
        logger.error(`Build blocked: ${build.blockedReason}`);
        return;
      }

      if (build.checksSucceeded) {
        logger.info(`Build passed: ${build.taskId}`);
        if (state.runUntil === "build") {
          logger.info(`Checkpoint: stopped after build`);
          return;
        }
      }
    } else {
      logger.info(`Skipping build (resumed from checkpoint)`);
    }

    if (!completedFromDb.has("repair")) {
      const repair = yield {
        ...buildRepairTask,
        prompt: `Repair the Eleventy + Sveltia website at ${state.targetDir}. Keep the CMS and content structure intact.
Follow the target project's AGENTS.md.
Use the source at ${state.originDir} for content. Return a build report with the files you changed.`,
      };

      if (repair.blocked) {
        logger.error(`Build repair blocked: ${repair.blockedReason}`);
        return;
      }

      if (!repair.checksSucceeded) {
        logger.error(`Build repair checks failed:\n${checkFailures(repair)}`);
        return;
      }

      logger.info(`Build repair passed: ${repair.taskId}`);

      if (state.runUntil === "repair") {
        logger.info(`Checkpoint: stopped after repair`);
        return;
      }
    } else {
      logger.info(`Skipping repair (resumed from checkpoint)`);
    }
  });

  logger.info(`Website migration project complete: ${project.id}`);
}
