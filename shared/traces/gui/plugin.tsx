import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  openTraceDb,
  loadAllPhases,
  groupByHierarchy,
  isValidTraceDb,
  getDbSummary,
} from "./board/model.ts";
import { renderTraceView } from "./board/trace-viewer.tsx";
import { getActiveDbPath } from "../../gui/db.ts";
import type { Clients } from "../../gui/utilities/events.ts";

const ARCHIVE_DIR = fileURLToPath(
  new URL(
    "../../../website-convert/integration/test-archive/",
    import.meta.url,
  ),
);

export const tracesPlugin = {
  mount: "/traces",
  name: "Traces",

  register(app: Hono, _clients: Clients, _dbArg?: string) {
    const tracesApp = new Hono();

    // View traces from the currently selected DB
    tracesApp.get("/", async (c) => {
      let dbPath = c.req.query("db");

      if (!dbPath) {
        // Fall back to the shared DB selection
        dbPath = getActiveDbPath();
      }

      if (!dbPath) {
        // No DB selected at all — redirect to the shared DB picker
        return c.redirect("/db");
      }

      // Resolve relative paths against archive dir
      const resolved = isAbsolute(dbPath)
        ? dbPath
        : join(ARCHIVE_DIR, dbPath.endsWith(".db") ? dbPath : `${dbPath}.db`);

      try {
        const db = openTraceDb(resolved);
        if (!isValidTraceDb(db)) {
          return c.html(
            `<p class="error">Not a valid trace database: ${resolved}</p>` +
              `<p><a href="/db">Choose a different database</a></p>`,
          );
        }

        const phases = loadAllPhases(db);
        const projects = groupByHierarchy(phases);
        const summary = getDbSummary(db);
        db.close();

        const label = `${resolved.split("/").pop()} (${summary.llmCalls} calls, ${summary.projects} projects)`;
        const html = renderTraceView(projects, label);
        return c.html(html);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return c.html(
          `<p class="error">Failed to open database: ${msg}</p>` +
            `<p><a href="/db">Try again</a></p>`,
        );
      }
    });

    // Also keep the direct ?db=<path> query param for manual/legacy access
    app.route("/traces", tracesApp);
    console.log(`  Traces mounted at /traces (archive: ${ARCHIVE_DIR})`);
  },
};

