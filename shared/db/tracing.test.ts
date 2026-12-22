import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import Database from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupSharedDb, resetSharedDb, run, hasDb } from "./db";

describe("shared trace DB", () => {
  let dbPath: string;
  let conn: Database;

  beforeEach(() => {
    resetSharedDb();
    dbPath = join(mkdtempSync(join(tmpdir(), "trace-")), "test.db");
    conn = new Database(dbPath, { strict: true });
    conn.run("PRAGMA foreign_keys = ON");
  });

  afterEach(() => {
    conn.close();
    rmSync(dbPath, { force: true });
  });

  test("setupSharedDb creates the llm_calls table", () => {
    setupSharedDb(conn);

    const tables = conn
      .query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.some((t) => t.name === "llm_calls")).toBeTrue();
  });

  test("hasDb returns false before setup, true after", () => {
    expect(hasDb()).toBeFalse();
    setupSharedDb(conn);
    expect(hasDb()).toBeTrue();
  });

  test("round-trips an llm_calls row", () => {
    setupSharedDb(conn);

    run(
      `INSERT INTO llm_calls (sessionId, phase, taskId, subtaskId, projectId, model, messages, response, promptTokens, completionTokens, totalTokens, durationMs)
       VALUES ($sessionId, $phase, $taskId, $subtaskId, $projectId, $model, $messages, $response, $promptTokens, $completionTokens, $totalTokens, $durationMs)`,
      {
        sessionId: "ses-1",
        phase: "execute",
        taskId: "task-1",
        subtaskId: "sub-1",
        projectId: "proj-1",
        model: "test-model",
        messages: JSON.stringify([{ role: "user", content: "hello" }]),
        response: JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" } }] }),
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        durationMs: 123,
      },
    );

    const rows = conn.query("SELECT * FROM llm_calls").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.sessionId).toBe("ses-1");
    expect(row.phase).toBe("execute");
    expect(row.taskId).toBe("task-1");
    expect(row.subtaskId).toBe("sub-1");
    expect(row.projectId).toBe("proj-1");
    expect(row.model).toBe("test-model");
    expect(row.promptTokens).toBe(10);
    expect(row.completionTokens).toBe(5);
    expect(row.totalTokens).toBe(15);
    expect(row.durationMs).toBe(123);
    expect(row.createdAt).toBeGreaterThan(0);
  });

  test("nulls for optional fields", () => {
    setupSharedDb(conn);

    run(
      `INSERT INTO llm_calls (sessionId, phase, messages, response)
       VALUES ($sessionId, $phase, $messages, $response)`,
      {
        sessionId: "ses-2",
        phase: "plan",
        messages: "[]",
        response: "{}",
      },
    );

    const rows = conn.query("SELECT * FROM llm_calls").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.taskId).toBeNull();
    expect(row.subtaskId).toBeNull();
    expect(row.projectId).toBeNull();
    expect(row.promptTokens).toBeNull();
    expect(row.completionTokens).toBeNull();
    expect(row.totalTokens).toBeNull();
    expect(row.durationMs).toBeNull();
  });

  test("run is a no-op when DB is not set up", () => {
    // hasDb is false, run should not throw
    run("INSERT INTO llm_calls (sessionId, phase, messages, response) VALUES (1,2,3,4)");
    expect(true).toBeTrue();
  });
});