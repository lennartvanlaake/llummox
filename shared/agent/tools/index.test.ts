import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { invokeTool } from "../../testing";
import { makeTempDir, removeTempDir } from "../testHelpers";
import { applyTool, bashTool, readTool, searchTool } from "./index";

describe("tools", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("agent-tools-");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  test("creates, reads, replaces, and searches a text file", async () => {
    const created = await invokeTool(
      applyTool,
      { operation: "create", path: "notes/a.txt", content: "hello\nworld" },
      { cwd: dir },
    );
    expect(created.text).toContain("Created");

    const read = await invokeTool(readTool, { path: "notes/a.txt" }, {
      cwd: dir,
    });
    expect(read.text).toContain("1\thello");
    expect(read.text).toContain("2\tworld");

    const replaced = await invokeTool(
      applyTool,
      {
        operation: "replace",
        path: "notes/a.txt",
        oldText: "world",
        newText: "agent",
      },
      { cwd: dir },
    );
    expect(replaced.text).toContain("replaced 1 occurrence");

    const found = await invokeTool(
      searchTool,
      { mode: "files", path: "notes", query: "a.txt" },
      { cwd: dir },
    );
    expect(found.text).toContain("notes/a.txt");
  });

  test("rejects paths outside cwd", async () => {
    const result = await invokeTool(readTool, { path: "../escape.txt" }, {
      cwd: dir,
    });
    expect(result.result.isError).toBe(true);
    expect(result.text).toContain("escapes cwd");

    const create = await invokeTool(
      applyTool,
      { operation: "create", path: "../escape.ts", content: "export {}" },
      { cwd: dir },
    );
    expect(create.result.isError).toBe(true);
    expect(create.text).toContain("escapes cwd");

    const search = await invokeTool(
      searchTool,
      { mode: "files", query: "x", path: "../" },
      { cwd: dir },
    );
    expect(search.result.isError).toBe(true);
    expect(search.text).toContain("escapes cwd");
  });

  test("exports the four tools", () => {
    expect([
      readTool.name,
      applyTool.name,
      searchTool.name,
      bashTool.name,
    ]).toEqual(["read", "apply", "search", "bash"]);
  });
});
