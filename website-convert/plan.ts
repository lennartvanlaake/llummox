import type { MainStateTypeOut } from ".";
import { LlamaClient } from "../shared/agent/core/llama";
import { setupDatabase as setupTodosDb } from "../todos/db";
import { setupSharedDb } from "../shared/db/db";
import { createTaskRunner } from "../todos/task/run";
import { runSequence } from "../todos/sequence.runner";
import type { PreflightFn } from "../todos/sequence.runner";
import {
  createResearchTask,
  createTargetResearchTask,
  createBuildTask,
  createBuildRepairTask,
} from "./config";
import { runPreflight } from "./preflight";

export async function plan(state: MainStateTypeOut) {
  const conn = setupTodosDb(state.db);
  setupSharedDb(conn);

  const llama = new LlamaClient();
  const runTask = createTaskRunner(llama, {
    cwd: state.targetDir,
    maxSubtasks: 40,
    maxReplans: 8,
    replanEvery: 6,
  });

  const buildTask = createBuildTask(state.targetDir, state.projectDir);

  const researchPreflight: PreflightFn = async ({ workspace }) => {
    const summary = await runPreflight(llama, state.originDir);
    workspace.setPreflight("research", summary);
  };

  await runSequence({
    projectName: "website-migration",
    runner: runTask,
    completedFromArgs: state.completedTasks,
    runUntil: state.runUntil,
    tasks: {
      research: {
        preset: createResearchTask(state.originDir),
        prompt: `We are creating a website with Eleventy and Sveltia that mirrors the content and layout of an existing website.
Your job is to get the information needed to plan this project.
The website is downloaded to ${state.originDir}.

Use the preflight summary to gauge the site's scale and structure before planning subtasks.
Target the summary and the key files it mentions.

EXCLUSIVELY look at files in this tree; assume it is complete. Ignore css, links and js for now.
Produce a layout, structure and page inventory suitable for the result schema.`,
        input: { originDir: state.originDir },
        preflight: researchPreflight,
      },
      targetResearch: {
        preset: createTargetResearchTask(state.targetDir),
        prompt: `Research the structure of the starter template at ${state.targetDir}. The input contains the analysis of the site we are migrating towards this template. Return observations and a plan.`,
      },
      build: {
        preset: buildTask,
        prompt: `Build the Eleventy + Sveltia website at ${state.targetDir} from the research data and the downloaded source at ${state.originDir}.
Replace the starter content. Follow AGENTS.md in the target project.
Use Markdown content in pages/, posts/ and authors/; use _data/settings.yml for site settings and admin/config.yml for Sveltia.
Use TSX layouts and components in _includes/. Keep existing layouts and styling unless content requires a change.
Expected output: a working Eleventy website with Sveltia CMS at ${state.targetDir} displaying the original website's content.`,
      },
      "build:repair": {
        preset: createBuildRepairTask(buildTask),
        prompt: `Repair the Eleventy + Sveltia website at ${state.targetDir}. Keep the CMS and content structure intact.
Follow the target project's AGENTS.md.
Use the source at ${state.originDir} for content. Return a build report with the files you changed.`,
      },
    },
  });
}
