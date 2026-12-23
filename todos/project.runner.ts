import { updateProject, getProject } from "./crud.ts";
import { WorkspaceStore } from "../shared/agent/workspace/store.ts";
import type { TaskOutput, TaskSpec } from "./task/run.ts";
import { logger } from "../shared/utils.ts";

/**
 * Context passed into the generator body of `runProject`.
 * `data` is the current accumulated project data — mutated after each task.
 * `workspace` is the shared workspace store for preflight/task data.
 */
export type ProjectContext = {
  projectId: string;
  data: unknown;
  workspace: WorkspaceStore;
};

/**
 * Run a sequence of tasks within a project, automatically accumulating data.
 *
 * Each `yield` submits a task and returns its `TaskOutput`.
 * The yielded task's `input` is merged on top of the current project data.
 * After the task completes, its `output.data` is merged into the project's
 * data blob, so subsequent tasks see the accumulated state.
 *
 * Example:
 * ```ts
 * await runProject(runTask, project.id, async (ctx) => {
 *   const research = yield { ...researchTask };
 *   if (research.blocked) return;
 *
 *   const build = yield { ...buildTask };
 *   if (build.checksSucceeded) return;
 *
 *   yield { ...buildRepairTask };
 * });
 * ```
 */
export async function runProject(
  runner: (spec: TaskSpec) => Promise<TaskOutput>,
  projectId: string,
  body: (ctx: ProjectContext) => AsyncGenerator<TaskSpec, void, TaskOutput>,
  onTaskComplete?: (output: TaskOutput) => boolean | Promise<boolean>,
): Promise<void> {
  const project = getProject(projectId);
  if (!project) throw new Error(`Project ${projectId} not found`);

  // Create shared workspace store, initialized from project data
  const workspace = new WorkspaceStore(
    typeof project.data === "object" && project.data !== null
      ? (project.data as Record<string, unknown>)
      : undefined,
  );

  const ctx: ProjectContext = { projectId, data: project.data, workspace };

  const gen = body(ctx);

  let prevOutput: TaskOutput | undefined;
  while (true) {
    let spec: TaskSpec;
    try {
      const result = prevOutput
        ? await gen.next(prevOutput)
        : await gen.next();
      if (result.done) break;
      spec = result.value;
    } catch (error) {
      logger.error(`[runProject] GENERATOR threw for project ${projectId}: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof Error && error.stack) {
        logger.error(error.stack);
      }
      break;
    }

    // Merge project data as input base, spec.input overrides
    const mergedInput = { ...(ctx.data as object), ...(spec.input as object) };
    try {
      prevOutput = await runner({
        ...spec,
        input: mergedInput,
        projectId,
        taskLabel: spec.taskLabel ?? spec.projectId ?? projectId,
        workspace: ctx.workspace,
      });
    } catch (error) {
      logger.error(`[runProject] RUNNER threw for project ${projectId}: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof Error && error.stack) {
        logger.error(error.stack);
      }
      break;
    }

    // Merge task output back into project data
    const newData = { ...(ctx.data as object), ...(prevOutput.data as object) };
    ctx.data = newData;
    try {
      await updateProject(projectId, { data: newData });
    } catch (error) {
      logger.error(`[runProject] DATA UPDATE failed for project ${projectId}: ${error instanceof Error ? error.message : String(error)}`);
      if (error instanceof Error && error.stack) {
        logger.error(error.stack);
      }
      break;
    }

    // Allow caller to stop the sequence (e.g. runUntil checkpoint)
    if (onTaskComplete && await onTaskComplete(prevOutput)) break;
  }
}