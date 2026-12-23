import { $ } from "bun";
import Database from "bun:sqlite";
import { exists, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "../../shared/utils.ts";
import type { MainStateTypeIn } from "../index";
import { run as runPlan } from "../index";
import { setupDatabase as setupTodosDb } from "../../todos/db";
import { listProjects, listProjectTasks } from "../../todos/crud";

export type TestFn = (state: MainStateTypeIn) => Promise<void>;

/** Registry of named integration tests. Add new tests here. */
const TESTS: Record<string, TestFn> = {
  plan: runPlan,
};

export const TEST_NAMES = Object.keys(TESTS).sort();

export type CheckpointMeta = {
  name: string;
  fixture: string;
  completedTasks: string[];
  runLabel?: string;
  timestamp: string;
};

export type RunnerOpts = {
  fixture: string;
  url: string;
  projectsBase: string;
  archiveDir?: string;
};

const DEFAULT_ARCHIVE = new URL("./test-archive/", import.meta.url).pathname;

export class IntegrationRunner {
  private dbPath: string;
  private archiveDir: string;
  private fixture: string;
  private url: string;
  private projectsBase: string;
  private resuming = false;

  constructor(opts: RunnerOpts) {
    this.fixture = opts.fixture;
    this.url = opts.url;
    this.projectsBase = opts.projectsBase;
    this.archiveDir = opts.archiveDir ?? DEFAULT_ARCHIVE;
    this.dbPath = join(import.meta.dir, `${opts.fixture}.db`);
  }

  /** Prepare the working DB: copy seed or restore from a checkpoint. */
  async setup(resumeFrom?: string): Promise<void> {
    this.resuming = Boolean(resumeFrom);
    if (resumeFrom) {
      const name = resumeFrom.endsWith(".db") ? resumeFrom : `${resumeFrom}.db`;
      const src = name.startsWith("/")
        ? name
        : join(this.archiveDir, name);
      await $`cp ${src} ${this.dbPath}`;
      logger.info(`Resumed from checkpoint: ${resumeFrom}`);
    } else {
      // Never inherit state from an interrupted previous run: resuming must be explicit
      await rm(this.dbPath, { force: true });
      new Database(this.dbPath).close();
      logger.info(`Starting fresh run for fixture "${this.fixture}"`);
    }
  }

  /**
   * Run a test, optionally stopping after a named task.
   * @param testName  Name from the test registry (default: "plan")
   * @param taskPattern  Stop after a task whose label matches (runUntil)
   */
  async runUntil(taskPattern?: string, testName = "plan"): Promise<CheckpointMeta> {
    const fn = TESTS[testName];
    if (!fn) throw new Error(`Unknown test "${testName}". Available: ${TEST_NAMES.join(", ")}`);

    const completedTasks = await this.discoverCompletedTasks();

    await fn({
      project: this.fixture,
      projectsBase: this.projectsBase,
      url: this.url,
      db: this.dbPath,
      runUntil: taskPattern,
      completedTasks: this.resuming && completedTasks.length > 0 ? completedTasks : undefined,
    });

    return this.buildMeta(taskPattern);
  }

  /** Run the named test to completion. */
  async runAll(testName = "plan"): Promise<CheckpointMeta> {
    return this.runUntil(undefined, testName);
  }

  /** Archive the current DB with a label and metadata. */
  async checkpoint(label: string): Promise<string> {
    await mkdir(this.archiveDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const stem = `${this.fixture}-${ts}-${label}`;
    const dbDest = join(this.archiveDir, `${stem}.db`);
    const metaDest = join(this.archiveDir, `${stem}.meta.json`);

    await $`cp ${this.dbPath} ${dbDest}`;

    const completedTasks = await this.discoverCompletedTasks();
    const meta: CheckpointMeta = {
      name: stem,
      fixture: this.fixture,
      completedTasks,
      runLabel: label,
      timestamp: new Date().toISOString(),
    };
    await writeFile(metaDest, JSON.stringify(meta, null, 2));

    logger.info(`Checkpoint saved: ${stem}`);
    return stem;
  }

  /** List all available checkpoints in the archive. */
  static async listCheckpoints(archiveDir?: string): Promise<CheckpointMeta[]> {
    const dir = archiveDir ?? DEFAULT_ARCHIVE;
    if (!(await exists(dir))) return [];
    const entries = await readdir(dir);
    const metaFiles = entries.filter((f) => f.endsWith(".meta.json")).sort();
    const metas: CheckpointMeta[] = [];
    for (const f of metaFiles) {
      try {
        const content = await readFile(join(dir, f), "utf8");
        metas.push(JSON.parse(content));
      } catch {
        // skip corrupt metadata
      }
    }
    return metas;
  }

  /** Remove the working DB. */
  async teardown(): Promise<void> {
    try {
      await $`rm ${this.dbPath}`;
    } catch {
      // ignore if already gone
    }
  }

  // -- private helpers --

  /** Scan the working DB for already-completed tasks. */
  private async discoverCompletedTasks(): Promise<string[]> {
    if (!(await exists(this.dbPath))) return [];

    try {
      const conn = setupTodosDb(this.dbPath);
      const projects = listProjects();
      const project = projects.find((p) => p.name === "website-migration");
      if (!project) return [];

      const tasks = listProjectTasks(project.id);
      const done: string[] = [];
      for (const t of tasks) {
        if (t.status === "done") {
          if (t.prompt.includes("research the structure of the starter template")) {
            done.push("targetResearch");
          } else if (t.prompt.includes("information needed to plan")) {
            done.push("research");
          } else if (t.prompt.includes("Build the Eleventy")) {
            done.push("build");
          } else if (t.prompt.includes("build task failed")) {
            done.push("repair");
          }
        }
      }
      return done;
    } catch {
      return [];
    }
  }

  private async buildMeta(lastLabel?: string): Promise<CheckpointMeta> {
    const completedTasks = await this.discoverCompletedTasks();
    return {
      name: `${this.fixture}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
      fixture: this.fixture,
      completedTasks,
      runLabel: lastLabel,
      timestamp: new Date().toISOString(),
    };
  }
}
