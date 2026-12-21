import { Hono } from "hono";
import { landingPage } from "./app.tsx";
import { createClients } from "./utilities/events.ts";
import { setActiveDbPath } from "./db.ts";
import { renderDbSelector } from "./db-selector.tsx";
import { readdir, readFile, exists } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Clients } from "./utilities/events.ts";

export type SubAppPlugin = {
  mount: string;
  name: string;
  register: (app: Hono, clients: Clients, dbArg?: string) => void;
};

export function startServer(plugins: SubAppPlugin[], dbArg?: string) {
  const port = Number(process.env.PORT ?? 3000);
  const app = new Hono();
  const clients = createClients();

  // Resolve archive dir relative to the project root (gui.tsx)
  const ARCHIVE_DIR = fileURLToPath(
    new URL("../../website-convert/integration/test-archive/", import.meta.url),
  );

  // Shared static assets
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

  // Sub-app list for nav + landing page
  const subApps = plugins.map(({ mount, name }) => ({ mount, name }));

  // Landing page
  app.get("/", (c) => c.html(landingPage(subApps)));

  // Shared DB selector
  app.get("/db", async (c) => {
    const dbs = await listArchiveDbs(ARCHIVE_DIR);
    const html = renderDbSelector(dbs, ARCHIVE_DIR, subApps);
    return c.html(html);
  });

  // Select a DB (redirects back to / after setting the shared state)
  app.get("/db/select", async (c) => {
    const path = c.req.query("path");
    if (!path) {
      const dbs = await listArchiveDbs(ARCHIVE_DIR);
      const html = renderDbSelector(dbs, ARCHIVE_DIR, subApps);
      return c.html(html);
    }
    setActiveDbPath(path);
    return c.redirect("/");
  });

  // Register each sub-app plugin
  for (const plugin of plugins) {
    plugin.register(app, clients, dbArg);
  }

  const server = Bun.serve({ port, fetch: app.fetch });

  console.log(`llummox GUI on http://localhost:${server.port}` +
    (dbArg ? ` (db: ${dbArg})` : ""));

  // If a dbArg was provided via CLI, select it immediately
  if (dbArg) {
    setActiveDbPath(dbArg);
  }

  function shutdown() {
    server.stop(true);
    process.exit(0);
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  return { app, server, clients };
}

async function listArchiveDbs(
  archiveDir: string,
): Promise<{ name: string; path: string; meta: string }[]> {
  try {
    if (!(await exists(archiveDir))) return [];
    const entries = await readdir(archiveDir);
    const dbFiles = entries.filter((f) => f.endsWith(".db")).sort().reverse();
    const result: { name: string; path: string; meta: string }[] = [];

    for (const dbFile of dbFiles) {
      const stem = dbFile.replace(/\.db$/, "");
      const metaPath = join(archiveDir, `${stem}.meta.json`);
      let meta = "";
      try {
        const metaContent = await readFile(metaPath, "utf8");
        const parsed = JSON.parse(metaContent);
        meta = `${parsed.fixture ?? "?"} · ${parsed.completedTasks?.join(", ") ?? "?"} · ${parsed.timestamp ?? "?"}`;
      } catch {
        meta = "No metadata";
      }
      result.push({
        name: stem,
        path: join(archiveDir, dbFile),
        meta,
      });
    }
    return result;
  } catch {
    return [];
  }
}