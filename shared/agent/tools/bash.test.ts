import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { invokeTool } from "../../testing";
import { makeTempDir, removeTempDir } from "../testHelpers";
import { bashTool } from "./bash";

describe("bash tool", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("agent-bash-");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  test("bash runs in the sandboxed cwd", async () => {
    const result = await invokeTool(bashTool, { command: "echo hi" }, {
      cwd: dir,
    });
    expect(result.text).toContain("hi");
  });
});
