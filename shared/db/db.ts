import Database, { type SQLQueryBindings } from "bun:sqlite";
import { migrate } from "../migrate.ts";

type Params = Extract<SQLQueryBindings, Record<string, unknown>>;

const migrationsDir = new URL("./migrations/", import.meta.url);

let db: Database | undefined;

export function setupSharedDb(connection: Database) {
  db = connection;
  migrate(connection, migrationsDir.pathname);
  return db;
}

/** Reset the shared db reference (for testing). */
export function resetSharedDb(): void {
  db = undefined;
}

export function hasDb(): boolean {
  return db !== undefined;
}

export function run(sql: string, params?: Params) {
  if (!db) return;
  db.query(sql).run(params ?? {});
}