import {
  applyTool,
  readTool,
  searchTool,
} from "../shared/agent/tools";
import type { TaskPreset } from "../todos/sequence.runner";
import { eleventyBuildCheck, filesReportedCheck, researchPagesCheck } from "./checks";
import { buildSchema, codeScout, scoutSchema } from "./schemas";

export function createResearchTask(originDir: string): TaskPreset {
  return {
    label: "research",
    cwd: originDir,
    schema: scoutSchema,
    kinds: ["page-analysis", "structure-analysis"],
    checks: [researchPagesCheck],
    maxSubtasks: 30,
    maxReplans: 6,
    replanEvery: 6,
    worker: {
      cwd: originDir,
      tools: [readTool, searchTool],
      systemPromptAppend: "Analyse HTML files for navigation and content.",
    },
    decomposer: {
      systemPromptAppend: `For page-analysis subtasks, use a report schema like:
type Schema = { url: string, title: string, description: string, navigation: string[] }
For structure-analysis subtasks, report layouts, structures or page groups as structured JSON.
Never pass the whole directory tree into a subtask input; put only the file paths or data it needs into the input object literal string and match them with inputSchema.`,
    },
    merger: {
      systemPromptAppend:
        "The result must describe layouts, repeated content structures and pages for an Eleventy + Sveltia rebuild.",
    },
  };
}

export function createTargetResearchTask(targetDir: string): TaskPreset {
  return {
    label: "targetResearch",
    cwd: targetDir,
    schema: codeScout,
    kinds: ["research"],
    checks: [],
    maxSubtasks: 30,
    maxReplans: 6,
    replanEvery: 6,
    worker: {
      cwd: targetDir,
      tools: [readTool, searchTool],
      systemPromptAppend: `This directory is a template for an 11ty + Sveltia site. Read only its documentation and configuration files (README, 11ty config, collection/layout files, CMS config) to learn the target format. Report what each file says about how content, layouts, collections and the CMS are structured. Do NOT compare against the source site or plan a migration yourself; just read the docs and report their contents factually.`,
    },
    decomposer: {
      systemPromptAppend: `Create small read-only subtasks that each inspect a specific doc or config file (README, 11ty config, collection/layout files, CMS config). Pass only the exact file paths each subtask needs via the input object literal string; never pass the whole directory tree. Do not create subtasks that plan a migration. Set inputSchema to a TS declaration matching the input keys, e.g. 'declare const data: { files: string[] }'. Reference live workspace values as \${workspace.tasks.targetResearch.output.files}.`,
    },
    merger: {
      systemPromptAppend:
        "Using only the docs and config reported by the subtasks, derive a concrete plan for turning the origin site into this target format: which files to create or replace, how to map content into layouts, collections and CMS config. Include the factual file inventory plus your suggested steps. This result is passed to the build task alongside the source site analysis (layouts, structures, pages).",
    },
  };
}

export function createBuildTask(
  targetDir: string,
  projectDir: string,
): TaskPreset {
  return {
    label: "build",
    cwd: targetDir,
    schema: buildSchema,
    kinds: ["page", "post", "author", "layout", "config"],
    checks: [filesReportedCheck, eleventyBuildCheck],
    maxSubtasks: 40,
    maxReplans: 8,
    replanEvery: 5,
    worker: {
      cwd: projectDir,
      tools: [applyTool, readTool, searchTool],
      systemPromptAppend: `You are an expert Eleventy developer. Prefer apply with replace_definition or replace over overwrite. Follow the target project's AGENTS.md.`,
    },
    decomposer: {
      systemPromptAppend: `Coder subtasks must report a schema like:
type Schema = { files: string[], notes: string }
The files array must name every file written or changed. Keep Markdown content plain; do not add Nunjucks, Liquid or client-side JavaScript.
Use the Eleventy content model: pages/*.md, posts/*.md, authors/*.md,
authors/authors.11tydata.js, pages/pages.11tydata.js, posts/posts.11tydata.js,
_data/settings.yml, admin/config.yml, _includes/layouts/, _includes/components/, and _includes/assets/css/site.css.
Use workspace paths: source site data is at workspace.tasks.research.output, target research is at workspace.tasks.targetResearch.output.`,
    },
    merger: {
      systemPromptAppend:
        "Merge the generated file reports into one build report. Do not claim files that no subtask reported.",
    },
  };
}

export function createBuildRepairTask(buildTask: TaskPreset): TaskPreset {
  return {
    label: "repair",
    ...buildTask,
    maxSubtasks: 30,
    worker: {
      ...buildTask.worker,
      systemPromptAppend: `Fix the failing build incrementally. Prefer apply with replace_definition or replace.`,
    },
    decomposer: {
      systemPromptAppend: `Create repair subtasks from the exact check failures. Each subtask must report:
type Schema = { files: string[], notes: string }`,
    },
  };
}
