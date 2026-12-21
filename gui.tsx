/**
 * llummox GUI entrypoint.
 *
 * Usage:
 *   bun run gui                     # start with default config
 *   bun run gui --db <path>         # pre-select a trace DB
 *
 * environment variables:
 *   PORT            — server port (default 3000)
 *   TODO_DB         — todos database path
 *   TODO_GUI_DB     — fallback todos database path
 */

import { startServer } from "./shared/gui/server.tsx";
import { todosPlugin } from "./todos/gui/plugin.tsx";
import { tracesPlugin } from "./shared/traces/gui/plugin.tsx";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ARCHIVE_DIR = fileURLToPath(
  new URL("./website-convert/integration/test-archive/", import.meta.url),
);

// Parse CLI args for --db <path>
const args = process.argv.slice(2);
let dbArg: string | undefined;

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--db" && i + 1 < args.length) {
    dbArg = args[i + 1];
    break;
  }
}

// If --db was given a partial name, try to resolve it relative to the archive
if (dbArg && !existsSync(dbArg)) {
  const tryPath = dbArg.endsWith(".db") ? dbArg : `${dbArg}.db`;
  const archivePath = join(ARCHIVE_DIR, tryPath);
  if (existsSync(archivePath)) {
    dbArg = archivePath;
  } else {
    console.warn(`Warning: DB not found at "${dbArg}" or "${archivePath}"`);
  }
}

startServer([todosPlugin, tracesPlugin], dbArg);