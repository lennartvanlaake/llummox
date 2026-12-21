import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { createClients } from "./utilities/events.ts";
import { setActiveDbPath } from "./db.ts";
import { createTraceDb, cleanupDb } from "./test-helper.ts";
import { createTodosApp } from "../../todos/gui/app.tsx";
import { createTask, createSubtask } from "../../todos/crud.ts";
import { setupDatabase } from "../../todos/db.ts";

// ── createTodosApp HTTP routes ─────────────────────────────────────────────

describe("createTodosApp HTTP routes", () => {
  beforeAll(() => {
    setupDatabase(":memory:");
  });

  it("GET / returns a full board page with DOCTYPE", async () => {
    const task = await createTask({ prompt: "Test task" });
    await createSubtask({ taskId: task.id, title: "Sub", description: "d" });

    const app = createTodosApp(createClients());
    const res = await app.request("/");
    expect(res.status).toBe(200);

    const body = await res.text();
    expect(body).toStartWith("<!DOCTYPE html>");
    expect(body).toContain("<title>Todos</title>");
    expect(body).toContain("Test task");
    expect(body).toContain("Sub");
    expect(body).toContain('sse-connect="/todos/events"');
  });

  it("GET /board returns a board fragment (no DOCTYPE)", async () => {
    const app = createTodosApp(createClients());
    const res = await app.request("/board");
    expect(res.status).toBe(200);

    const body = await res.text();
    expect(body).not.toContain("<!DOCTYPE html>");
    expect(body).toContain('class="board"');
  });

  it("GET /events returns an SSE stream", async () => {
    const app = createTodosApp(createClients());
    const res = await app.request("/events");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    await res.body?.cancel();
  });
});

// ── tracesPlugin HTTP routes ───────────────────────────────────────────────

describe("tracesPlugin HTTP routes", () => {
  let traceDbPath: string;

  beforeAll(() => {
    traceDbPath = createTraceDb([
      {
        projectId: "test-proj", taskId: "test-task", subtaskId: null,
        phase: "plan", model: "gpt-4", messages: "[]", response: "ok",
        promptTokens: 10, completionTokens: 5, totalTokens: 15,
        durationMs: 100, createdAt: 1,
      },
    ]);
  });

  afterAll(() => {
    cleanupDb(traceDbPath);
  });

  beforeEach(() => setActiveDbPath(undefined));

  async function buildTracesApp() {
    const { tracesPlugin } = await import("../traces/gui/plugin.tsx");
    const app = new Hono();
    const clients = createClients();
    const PUBLIC_DIR = new URL("./public/", import.meta.url);
    const ASSETS = new Set(["app.css", "fold.js", "htmx.min.js", "oat.min.css", "sse.js"]);
    app.get("/static/:name", async (c) => {
      const name = c.req.param("name");
      if (!ASSETS.has(name)) return c.notFound();
      const file = Bun.file(new URL(name, PUBLIC_DIR));
      if (!(await file.exists())) return c.notFound();
      return new Response(file, { headers: { "Content-Type": file.type, "Cache-Control": "no-cache" } });
    });
    tracesPlugin.register(app as any, clients as any);
    return { app, clients };
  }

  it("GET /traces redirects to /db when no active DB", async () => {
    const { app } = await buildTracesApp();
    const res = await app.request("/traces");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/db");
  });

  it("GET /traces renders trace tree using shared DB state", async () => {
    setActiveDbPath(traceDbPath);
    const { app } = await buildTracesApp();
    const res = await app.request("/traces");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Trace Viewer");
    expect(body).toContain("test-proj");
    expect(body).toContain("test-task");
    expect(body).toContain("gpt-4");
  });

  it("GET /traces?db=<path> overrides shared DB state", async () => {
    const { app } = await buildTracesApp();
    const res = await app.request("/traces?db=" + encodeURIComponent(traceDbPath));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Trace Viewer");
    expect(body).toContain("test-proj");
  });

  it("GET /traces?db=<bad_path> shows error", async () => {
    const { app } = await buildTracesApp();
    const res = await app.request("/traces?db=/nonexistent/traces.db");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Failed to open database");
    expect(body).toContain('href="/db"');
  });

  it("validates trace DB and shows error for non-trace DB", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const Database = (await import("bun:sqlite")).default;
    const dir = mkdtempSync(join(tmpdir(), "gui-test-"));
    const badDbPath = join(dir, "not-trace.db");
    const db = new Database(badDbPath, { strict: true });
    db.run("CREATE TABLE foo (id INTEGER)");
    db.close();

    try {
      const { app } = await buildTracesApp();
      const res = await app.request("/traces?db=" + encodeURIComponent(badDbPath));
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("Not a valid trace database");
      expect(body).toContain('href="/db"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
