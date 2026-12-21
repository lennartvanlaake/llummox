import { describe, expect, it } from "bun:test";
import Database from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  openTraceDb,
  groupByHierarchy,
  getDbSummary,
  isValidTraceDb,
} from "./model.ts";
import { createTraceDb, cleanupDb } from "../../../gui/test-helper.ts";

describe("isValidTraceDb", () => {
  it("returns true for a DB with llm_calls table", () => {
    const dbPath = createTraceDb([{ phase: "plan" }]);
    try {
      const db = openTraceDb(dbPath);
      expect(isValidTraceDb(db)).toBe(true);
      db.close();
    } finally {
      cleanupDb(dbPath);
    }
  });

  it("returns false for a DB without llm_calls table", () => {
    const dir = mkdtempSync(join(tmpdir(), "gui-test-"));
    const dbPath = join(dir, "empty.db");
    const db = new Database(dbPath, { strict: true });
    db.run("CREATE TABLE other (id INTEGER)");
    db.close();
    try {
      const opened = openTraceDb(dbPath);
      expect(isValidTraceDb(opened)).toBe(false);
      opened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns false for an invalid path", () => {
    expect(isValidTraceDb(null as any)).toBe(false);
  });
});

describe("getDbSummary", () => {
  it("counts distinct projects, tasks, subtasks, and total calls", () => {
    const dbPath = createTraceDb([
      { projectId: "proj1", taskId: "task1", subtaskId: "sub1", phase: "plan", createdAt: 1 },
      { projectId: "proj1", taskId: "task1", subtaskId: "sub1", phase: "execute", createdAt: 2 },
      { projectId: "proj1", taskId: "task1", subtaskId: "sub2", phase: "plan", createdAt: 3 },
      { projectId: "proj2", taskId: "task2", subtaskId: null, phase: "plan", createdAt: 4 },
    ]);
    try {
      const db = openTraceDb(dbPath);
      const summary = getDbSummary(db);
      expect(summary.projects).toBe(2);
      expect(summary.tasks).toBe(2);
      expect(summary.subtasks).toBe(2);
      expect(summary.llmCalls).toBe(4);
      db.close();
    } finally {
      cleanupDb(dbPath);
    }
  });

  it("returns zeros for an empty trace DB", () => {
    const dbPath = createTraceDb([]);
    try {
      const db = openTraceDb(dbPath);
      const summary = getDbSummary(db);
      expect(summary).toEqual({ projects: 0, tasks: 0, subtasks: 0, llmCalls: 0 });
      db.close();
    } finally {
      cleanupDb(dbPath);
    }
  });
});

describe("groupByHierarchy", () => {
  it("groups phases into project → task → subtask tree", () => {
    const phases = [
      { id: 1, sessionId: null, phase: "plan", taskId: "t1", subtaskId: "s1", projectId: "p1", model: "gpt-4", messages: "[]", response: "ok", promptTokens: 10, completionTokens: 5, totalTokens: 15, durationMs: 100, createdAt: 1 },
      { id: 2, sessionId: null, phase: "execute", taskId: "t1", subtaskId: "s1", projectId: "p1", model: "gpt-4", messages: "[]", response: "ok", promptTokens: 20, completionTokens: 10, totalTokens: 30, durationMs: 200, createdAt: 2 },
      { id: 3, sessionId: null, phase: "plan", taskId: "t1", subtaskId: null, projectId: "p1", model: "gpt-4", messages: "[]", response: "ok", promptTokens: 5, completionTokens: 3, totalTokens: 8, durationMs: 50, createdAt: 3 },
      { id: 4, sessionId: null, phase: "plan", taskId: null, subtaskId: null, projectId: "p1", model: "gpt-4", messages: "[]", response: "ok", promptTokens: 1, completionTokens: 1, totalTokens: 2, durationMs: 10, createdAt: 4 },
    ];
    const projects = groupByHierarchy(phases as any);
    expect(projects).toHaveLength(1);
    expect(projects[0]!.projectId).toBe("p1");
    expect(projects[0]!.unownedPhases).toHaveLength(1);
    expect(projects[0]!.unownedPhases[0]!.id).toBe(4);
    expect(projects[0]!.tasks).toHaveLength(1);
    expect(projects[0]!.tasks[0]!.taskId).toBe("t1");
    expect(projects[0]!.tasks[0]!.unownedPhases).toHaveLength(1);
    expect(projects[0]!.tasks[0]!.unownedPhases[0]!.id).toBe(3);
    expect(projects[0]!.tasks[0]!.subtasks).toHaveLength(1);
    expect(projects[0]!.tasks[0]!.subtasks[0]!.subtaskId).toBe("s1");
    expect(projects[0]!.tasks[0]!.subtasks[0]!.phases).toHaveLength(2);
  });

  it("sorts projects by earliest phase createdAt", () => {
    const phases = [
      { id: 1, projectId: "p2", taskId: null, subtaskId: null, createdAt: 10 } as any,
      { id: 2, projectId: "p1", taskId: null, subtaskId: null, createdAt: 5 } as any,
      { id: 3, projectId: "p3", taskId: null, subtaskId: null, createdAt: 20 } as any,
    ];
    const projects = groupByHierarchy(phases);
    expect(projects.map((p) => p.projectId)).toEqual(["p1", "p2", "p3"]);
  });

  it("handles project-less phases with __no_project__ key", () => {
    const phases = [
      { id: 1, projectId: null, taskId: null, subtaskId: null, createdAt: 1 } as any,
    ];
    const projects = groupByHierarchy(phases);
    expect(projects).toHaveLength(1);
    expect(projects[0]!.projectId).toBe("__no_project__");
  });
});
