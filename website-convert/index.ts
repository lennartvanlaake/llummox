import { init } from "./init.ts";
import { plan } from "./plan.ts";


export type MainStateTypeIn = {
  url: string,
  project: string,
  db: string,
  projectsBase: string,
  /** Stop after a task whose prompt includes this string. */
  runUntil?: string,
  /** Task prompt fragments already completed (for resume from checkpoint). */
  completedTasks?: string[],
}

export type MainStateTypeOut = {
  url: string,
  project: string,
  db: string
  projectsBase: string,
  projectDir: string,
  originDir: string,
  targetDir: string
  runUntil?: string,
  completedTasks?: string[],
}

export async function run(state: MainStateTypeIn) {
  await init(state);
  await plan(state as MainStateTypeOut);
}


