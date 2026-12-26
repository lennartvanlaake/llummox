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

  const targetResearchPreflight: PreflightFn = async ({ workspace }) => {
    const summary = await runPreflight(
      llama,
      state.targetDir,
      "the Eleventy + Sveltia starter template we are migrating to",
    );
    workspace.setPreflight("targetResearch", summary);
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

Use the preflight survey to gauge the site's scale and structure before planning subtasks.
Target the key files it mentions. Workers will read those files later; you only plan their work.

The preflight tree is your file inventory — treat it as complete and do NOT try to read the files yourself. Ignore css, links and js for now.
Plan subtasks that will produce a layout, structure and page inventory suitable for the result schema.`,
        input: { originDir: state.originDir },
        preflight: researchPreflight,
      },
      targetResearch: {
        preset: createTargetResearchTask(state.targetDir),
        prompt: `Read the docs of the starter template at ${state.targetDir}. The goal is to find out how to copy the content of the website researched in the previous step into this template.`,
      },
      build: {
        preset: buildTask,
        prompt: `Build the Eleventy + Sveltia website at ${state.targetDir} from the downloaded source at ${state.originDir}.
The task input contains the source site analysis (layouts, structures, pages) and the target research (files, observations, plan, conclusion).
Follow AGENTS.md and the target research plan. Replace the starter content.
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
