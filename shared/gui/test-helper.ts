/**
 * Shared test helpers for GUI tests.
 */

import Database from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Hono } from "hono";
import { createClients } from "./utilities/events.ts";
import { landingPage } from "./app.tsx";
import { renderDbSelector } from "./db-selector.tsx";
import { setActiveDbPath } from "./db.ts";

// ── Trace DB helpers ─────────────────────────────────────────────────────────

/** Create a temporary SQLite file containing an llm_calls table. */
export function createTraceDb(
  rows: {
    sessionId?: string | null;
    phase?: string;
    taskId?: string | null;
    subtaskId?: string | null;
    projectId?: string | null;
    model?: string | null;
    messages?: string;
    response?: string;
    promptTokens?: number | null;
    completionTokens?: number | null;
    totalTokens?: number | null;
    durationMs?: number | null;
    createdAt?: number;
  }[],
): string {
  const dir = mkdtempSync(join(tmpdir(), "gui-test-"));
  const dbPath = join(dir, "traces.db");
  const db = new Database(dbPath, { strict: true });
  db.run(`
    CREATE TABLE llm_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sessionId TEXT,
      phase TEXT NOT NULL,
      taskId TEXT,
      subtaskId TEXT,
      projectId TEXT,
      model TEXT,
      messages TEXT NOT NULL DEFAULT '[]',
      response TEXT NOT NULL DEFAULT '',
      promptTokens INTEGER,
      completionTokens INTEGER,
      totalTokens INTEGER,
      durationMs INTEGER,
      createdAt INTEGER NOT NULL DEFAULT 0
    )
  `);

  const insert = db.prepare(`
    INSERT INTO llm_calls (sessionId, phase, taskId, subtaskId, projectId, model, messages, response, promptTokens, completionTokens, totalTokens, durationMs, createdAt)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
  `);

  for (const row of rows) {
    insert.run(
      row.sessionId ?? null,
      row.phase ?? "plan",
      row.taskId ?? null,
      row.subtaskId ?? null,
      row.projectId ?? null,
      row.model ?? null,
      row.messages ?? "[]",
      row.response ?? "",
      row.promptTokens ?? null,
      row.completionTokens ?? null,
      row.totalTokens ?? null,
      row.durationMs ?? null,
      row.createdAt ?? 0,
    );
  }

  db.close();
  return dbPath;
}

/** Remove the parent temp dir of a DB created by createTraceDb. */
export function cleanupDb(dbPath: string) {
  try {
    rmSync(join(dbPath, ".."), { recursive: true, force: true });
  } catch {
    // ignore
  }
}

// ── Hono app builder (no port binding) ──────────────────────────────────────

type Plugin = {
  mount: string;
  name: string;
  register: (app: Hono, clients: any, dbArg?: string) => void;
};

/**
 * Build a Hono app with shared routes (static, landing, db selector, plugins)
 * without binding a port. Use `app.request()` to make test requests.
 */
export function buildApp(plugins: Plugin[]) {
  const app = new Hono();
  const clients = createClients();

  const PUBLIC_DIR = new URL("./public/", import.meta.url);
  const ASSETS = new Set([
    "app.css", "fold.js", "htmx.min.js", "oat.min.css", "sse.js",
  ]);

  app.get("/static/:name", async (c) => {
    const name = c.req.param("name");
    if (!ASSETS.has(name)) return c.notFound();
    const file = Bun.file(new URL(name, PUBLIC_DIR));
    if (!(await file.exists())) return c.notFound();
    return new Response(file, {
      headers: { "Content-Type": file.type, "Cache-Control": "no-cache" },
    });
  });

  const subApps = plugins.map(({ mount, name }) => ({ mount, name }));
  app.get("/", (c) => c.html(landingPage(subApps)));

  app.get("/db", (c) => {
    const html = renderDbSelector([], "/archive", subApps);
    return c.html(html);
  });

  app.get("/db/select", (c) => {
    const path = c.req.query("path");
    if (!path) {
      const html = renderDbSelector([], "/archive", subApps);
      return c.html(html);
    }
    setActiveDbPath(path);
    return c.redirect("/");
  });

  for (const plugin of plugins) {
    plugin.register(app, clients);
  }

  return { app, clients };
}