import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { startServer } from "./server.tsx";
import { setActiveDbPath, getActiveDbPath } from "./db.ts";
import { buildApp } from "./test-helper.ts";

describe("startServer app routes", () => {
  beforeEach(() => setActiveDbPath(undefined));

  it("GET / returns landing page", async () => {
    const { app } = buildApp([]);
    const res = await app.request("/");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("<h2>Welcome</h2>");
  });

  it("GET /db returns the DB selector page", async () => {
    const { app } = buildApp([]);
    const res = await app.request("/db");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Select a Database");
    expect(body).toContain("<form");
  });

  it("GET /db/select?path=<path> sets the active DB and redirects", async () => {
    const { app } = buildApp([]);
    const res = await app.request("/db/select?path=/foo/traces.db");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    expect(getActiveDbPath()).toBe("/foo/traces.db");
  });

  it("GET /db/select with no path re-renders the selector", async () => {
    const { app } = buildApp([]);
    const res = await app.request("/db/select");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Select a Database");
  });

  it("registers plugins and serves their routes", async () => {
    const pluginRoutes: string[] = [];
    const { app } = buildApp([
      {
        mount: "/test",
        name: "Test",
        register(app: Hono) {
          app.get("/test/hello", (c) => c.text("world"));
          pluginRoutes.push("called");
        },
      },
    ]);

    const res = await app.request("/test/hello");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("world");
    expect(pluginRoutes).toContain("called");
  });

  it("serves whitelisted static assets", async () => {
    const { app } = buildApp([]);
    const css = await app.request("/static/app.css");
    expect(css.status).toBe(200);
    const htmx = await app.request("/static/htmx.min.js");
    expect(htmx.status).toBe(200);
    const sse = await app.request("/static/sse.js");
    expect(sse.status).toBe(200);
  });

  it("rejects non-whitelisted static assets", async () => {
    const { app } = buildApp([]);
    const dotdots = await app.request("/static/../server.tsx");
    expect(dotdots.status).toBe(404);
    const unknown = await app.request("/static/secret.txt");
    expect(unknown.status).toBe(404);
  });
});

describe("startServer with port binding", () => {
  const servers: ReturnType<typeof startServer>[] = [];

  afterAll(() => {
    for (const s of servers) s.server.stop(true);
  });

  it("starts a server and returns app, server, and clients", () => {
    const orig = process.env.PORT;
    process.env.PORT = "0";
    try {
      const result = startServer([]);
      servers.push(result);
      expect(result.app).toBeDefined();
      expect(result.server).toBeDefined();
      expect(result.server.port).toBeGreaterThan(0);
      expect(result.clients).toBeDefined();
    } finally {
      if (orig === undefined) delete process.env.PORT;
      else process.env.PORT = orig;
    }
  });
});
