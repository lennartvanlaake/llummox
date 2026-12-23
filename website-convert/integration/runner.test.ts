import { $ } from "bun";
import { describe, expect, it, mock, beforeEach, afterEach } from "bun:test";
import { exists, mkdir, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { IntegrationRunner } from "./runner.ts";

const TMP = join(import.meta.dir, ".test-tmp");
const ARCHIVE = join(TMP, "test-archive");
const FIXTURES = join(import.meta.dir, "fixtures");

describe("IntegrationRunner", () => {
  beforeEach(async () => {
    await mkdir(TMP, { recursive: true });
    await mkdir(ARCHIVE, { recursive: true });
  });

  afterEach(async () => {
    await rm(TMP, { recursive: true, force: true });
  });

  it("setup creates working DB and teardown removes it", async () => {
    const runner = new IntegrationRunner({
      fixture: "tuesday",
      url: "https://isittuesday.org",
      projectsBase: FIXTURES,
      archiveDir: ARCHIVE,
    });

    await runner.setup();
    expect(await exists(runner["dbPath"])).toBe(true);

    await runner.teardown();
    expect(await exists(runner["dbPath"])).toBe(false);
  });

  it("fresh setup discards a stale DB instead of implicitly resuming", async () => {
    const runner = new IntegrationRunner({
      fixture: "tuesday",
      url: "https://isittuesday.org",
      projectsBase: FIXTURES,
      archiveDir: ARCHIVE,
    });

    await runner.setup();
    await $`sqlite3 ${runner["dbPath"]} "CREATE TABLE _marker (v TEXT); INSERT INTO _marker VALUES ('stale');"`;
    await runner.setup();

    const { stdout } = await $`sqlite3 ${runner["dbPath"]} "SELECT COUNT(*) FROM sqlite_master WHERE name='_marker';"`.quiet();
    expect(stdout.toString().trim()).toBe("0");
    expect(await runner["discoverCompletedTasks"]()).toEqual([]);

    await runner.teardown();
  });

  it("checkpoint saves db + meta file and listCheckpoints finds them", async () => {
    const runner = new IntegrationRunner({
      fixture: "tuesday",
      url: "https://isittuesday.org",
      projectsBase: FIXTURES,
      archiveDir: ARCHIVE,
    });

    await runner.setup();
    const stem = await runner.checkpoint("research");
    await runner.teardown();

    // Verify files exist
    const entries = await readdir(ARCHIVE);
    expect(entries).toContain(`${stem}.db`);
    expect(entries).toContain(`${stem}.meta.json`);

    // Verify listing
    const checkpoints = await IntegrationRunner.listCheckpoints(ARCHIVE);
    expect(checkpoints.length).toBeGreaterThanOrEqual(1);
    const match = checkpoints.find((c) => c.name === stem);
    expect(match).toBeDefined();
    expect(match!.fixture).toBe("tuesday");
  });

  it("setup with resumeFrom copies an archived checkpoint back", async () => {
    // First: create a checkpoint
    const r1 = new IntegrationRunner({
      fixture: "tuesday",
      url: "https://isittuesday.org",
      projectsBase: FIXTURES,
      archiveDir: ARCHIVE,
    });
    await r1.setup();
    // Stamp a marker into the DB so we can tell it's the checkpointed copy
    const dbPath = r1["dbPath"];
    await $`sqlite3 ${dbPath} "CREATE TABLE IF NOT EXISTS _marker (v TEXT)"`;
    await $`sqlite3 ${dbPath} "INSERT INTO _marker VALUES ('checkpointed')"`;
    const stem = await r1.checkpoint("research");
    await r1.teardown();

    // Second: resume from that checkpoint
    const r2 = new IntegrationRunner({
      fixture: "tuesday",
      url: "https://isittuesday.org",
      projectsBase: FIXTURES,
      archiveDir: ARCHIVE,
    });
    await r2.setup(stem);
    const restoredPath = r2["dbPath"];
    const val = await $`sqlite3 ${restoredPath} "SELECT v FROM _marker"`.text();
    expect(val.trim()).toBe("checkpointed");
    await r2.teardown();
  });

  it("discoverCompletedTasks returns empty for a fresh DB", async () => {
    const runner = new IntegrationRunner({
      fixture: "tuesday",
      url: "https://isittuesday.org",
      projectsBase: FIXTURES,
      archiveDir: ARCHIVE,
    });
    await runner.setup();
    // Fresh DB has no project → no completed tasks
    const tasks = await runner["discoverCompletedTasks"]();
    expect(tasks).toEqual([]);
    await runner.teardown();
  });
});
