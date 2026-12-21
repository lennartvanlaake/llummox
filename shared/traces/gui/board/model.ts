import Database from "bun:sqlite";

export type PhaseRecord = {
  id: number;
  sessionId: string | null;
  phase: string;
  taskId: string | null;
  subtaskId: string | null;
  projectId: string | null;
  model: string | null;
  messages: string;
  response: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  createdAt: number;
};

export type SubtaskGroup = {
  subtaskId: string;
  phases: PhaseRecord[];
};

export type TaskGroup = {
  taskId: string;
  subtasks: SubtaskGroup[];
  unownedPhases: PhaseRecord[];  // phases without a subtaskId (e.g. plan, merge, check at task level)
};

export type ProjectGroup = {
  projectId: string;
  tasks: TaskGroup[];
  unownedPhases: PhaseRecord[];  // phases without a taskId
};

export function openTraceDb(dbPath: string): Database {
  const db = new Database(dbPath, { readonly: true });
  try {
    db.run("PRAGMA foreign_keys = ON");
  } catch {
    // ignore — virtual-table extensions (vec0, FTS5) may prevent PRAGMA
  }
  return db;
}

/** Load all trace records from a DB, ordered chronologically. */
export function loadAllPhases(db: Database): PhaseRecord[] {
  const rows = db
    .query(
      `SELECT id, sessionId, phase, taskId, subtaskId, projectId, model,
              messages, response, promptTokens, completionTokens, totalTokens,
              durationMs, createdAt
       FROM llm_calls
       ORDER BY createdAt ASC, id ASC`,
    )
    .all() as PhaseRecord[];
  return rows;
}

/** Group phases into project → task → subtask hierarchy. */
export function groupByHierarchy(phases: PhaseRecord[]): ProjectGroup[] {
  const projectsMap = new Map<string, ProjectGroup>();
  const projectlessPhases: PhaseRecord[] = [];

  for (const phase of phases) {
    const projId = phase.projectId ?? "__no_project__";

    let project = projectsMap.get(projId);
    if (!project) {
      project = { projectId: projId, tasks: [], unownedPhases: [] };
      projectsMap.set(projId, project);
    }

    if (!phase.taskId) {
      project.unownedPhases.push(phase);
      continue;
    }

    // Find or create task group
    let taskGroup = project.tasks.find((t) => t.taskId === phase.taskId);
    if (!taskGroup) {
      taskGroup = { taskId: phase.taskId, subtasks: [], unownedPhases: [] };
      project.tasks.push(taskGroup);
    }

    if (!phase.subtaskId) {
      taskGroup.unownedPhases.push(phase);
      continue;
    }

    // Find or create subtask group
    let subtaskGroup = taskGroup.subtasks.find(
      (s) => s.subtaskId === phase.subtaskId,
    );
    if (!subtaskGroup) {
      subtaskGroup = { subtaskId: phase.subtaskId, phases: [] };
      taskGroup.subtasks.push(subtaskGroup);
    }

    subtaskGroup.phases.push(phase);
  }

  // Sort tasks and subtasks by their earliest phase
  for (const project of projectsMap.values()) {
    project.tasks.sort(
      (a, b) =>
        earliestPhase(a).createdAt - earliestPhase(b).createdAt,
    );
    for (const task of project.tasks) {
      task.subtasks.sort(
        (a, b) =>
          a.phases[0]!.createdAt - b.phases[0]!.createdAt,
      );
    }
  }

  // Sort projects by earliest phase
  const result = [...projectsMap.values()].sort(
    (a, b) =>
      earliestProjectPhase(a).createdAt -
      earliestProjectPhase(b).createdAt,
  );

  return result;
}

function earliestPhase(task: TaskGroup): PhaseRecord {
  if (task.unownedPhases.length > 0) return task.unownedPhases[0]!;
  if (task.subtasks.length > 0 && task.subtasks[0]!.phases.length > 0)
    return task.subtasks[0]!.phases[0]!;
  return { createdAt: 0 } as PhaseRecord;
}

function earliestProjectPhase(project: ProjectGroup): PhaseRecord {
  if (project.unownedPhases.length > 0) return project.unownedPhases[0]!;
  if (project.tasks.length > 0) return earliestPhase(project.tasks[0]!);
  return { createdAt: 0 } as PhaseRecord;
}

/** Get a summary of all tables in a trace DB (for the DB picker). */
export function getDbSummary(db: Database): {
  projects: number;
  tasks: number;
  subtasks: number;
  llmCalls: number;
} {
  const projects = (
    db.query(
      "SELECT COUNT(DISTINCT projectId) AS count FROM llm_calls WHERE projectId IS NOT NULL",
    ).get() as { count: number }
  ).count;
  const tasks = (
    db.query(
      "SELECT COUNT(DISTINCT taskId) AS count FROM llm_calls WHERE taskId IS NOT NULL",
    ).get() as { count: number }
  ).count;
  const subtasks = (
    db.query(
      "SELECT COUNT(DISTINCT subtaskId) AS count FROM llm_calls WHERE subtaskId IS NOT NULL",
    ).get() as { count: number }
  ).count;
  const llmCalls = (
    db.query("SELECT COUNT(*) AS count FROM llm_calls").get() as {
      count: number;
    }
  ).count;
  return { projects, tasks, subtasks, llmCalls };
}

/** Try to verify a path is a valid trace DB. */
export function isValidTraceDb(db: Database): boolean {
  try {
    const tables = db
      .query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='llm_calls'",
      )
      .all() as { name: string }[];
    return tables.length > 0;
  } catch {
    return false;
  }
}