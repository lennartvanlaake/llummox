import { normalize } from "node:path";
import { readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { $ } from "bun";
import type { MainStateTypeIn, MainStateTypeOut } from ".";
import { logger } from "../shared/utils";
import child_process from "node:child_process";
import util from "node:util";
const exec = util.promisify(child_process.exec);

function getBaseProjectDir(project: string, base?: string) {

  const projectsDir = base ?? `${import.meta.dir}/projects`
  return normalize(`${projectsDir}/${project}`);
}
function getBaseOriginDir(project: string, base?: string) {
  return `${getBaseProjectDir(project, base)}/original`;
}

function getBaseTargetDir(project: string, base?: string) {
  return `${getBaseProjectDir(project, base)}/target`;
}

function directoryNotEmpty(dir: string) {
  if (!existsSync(dir)) return false;
  return (async () => (await readdir(dir)).length > 0)();
}

function checkOriginNeedsInit(state: MainStateTypeOut): boolean {
  return !directoryNotEmpty(getBaseOriginDir(state.project, state.projectsBase));
}

function checkTargetNeedsInit(state: MainStateTypeOut): boolean {
  if (directoryNotEmpty(state.targetDir!)) {
    return false
  }
  return true;
}

export async function init(inState: MainStateTypeIn): Promise<MainStateTypeOut> {
  const state = inState as MainStateTypeOut
  state.originDir = getBaseOriginDir(state.project, state.projectsBase);
  state.targetDir = getBaseTargetDir(state.project, state.projectsBase);
  state.projectDir = getBaseProjectDir(state.project, state.projectsBase);

  if (checkOriginNeedsInit(state)) {
    const originDir = getBaseOriginDir(state.project, state.projectsBase);
    await $`mkdir -p ${originDir}`;
    try {


      // const result = await exec(`cd ${import.meta.dir} && ls -la`, { shell: "zsh" })
      const result = await exec(`cd ${import.meta.dir}/website-downloader && source .venv/bin/activate && pip install -e . && website-downloader --url ${state.url} --destination ${originDir}`, { shell: "zsh" })
      logger.info(result.stderr)
      logger.info(result.stdout)
      // await $`wget --mirror --convert-links --adjust-extension --page-requisites --no-parent ${state.url} -P ${originDir}`;
    } catch (e) {
      logger.error(e)
    }
  }

  if (checkTargetNeedsInit(state)) {
    const targetDir = getBaseTargetDir(state.project, state.projectsBase);
    await $`mkdir -p ${targetDir}`;
    await $`git clone git@github.com:lennartvanlaake/11ty-sveltia-template.git ${targetDir}`;
    state.targetDir = `${targetDir}`;
  }
  await $`cd ${state.targetDir} && git pull origin main`;
  return state;
}
