import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { invokeTool } from "../../testing";
import { makeTempDir, removeTempDir } from "../testHelpers";
import { applyTool } from "./editing/tool";
import { searchTool } from "./search";

describe("search tool", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("agent-search-");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  test("search symbols outlines AST definitions", async () => {
    const source = [
      "/** docs */",
      "export function helloWorld(name: string): string {",
      "  return name;",
      "}",
      "",
      "export class Greeter {",
      "  greet(name: string) {",
      "    return name;",
      "  }",
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/greet.ts", content: source },
      { cwd: dir },
    );

    const outline = await invokeTool(
      searchTool,
      { mode: "symbols", path: "src/greet.ts" },
      { cwd: dir },
    );
    expect(outline.text).toContain("src/greet.ts:");
    expect(outline.text).toContain("function helloWorld");
    expect(outline.text).toContain("class Greeter");
    expect(outline.text).toContain("method Greeter.greet");
  });

  test("search finds files, content, and symbols", async () => {
    const source = [
      "/** docs */",
      "export function helloWorld(name: string): string {",
      "  return name;",
      "}",
      "",
      "export class Greeter {",
      "  greet(name: string) {",
      "    return name;",
      "  }",
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/greet.ts", content: source },
      { cwd: dir },
    );
    await invokeTool(
      applyTool,
      {
        operation: "create",
        path: "src/App.tsx",
        content: "export function App() { return <div>hi</div>; }\n",
      },
      { cwd: dir },
    );

    const fuzzy = await invokeTool(
      searchTool,
      { mode: "files", query: "greet" },
      { cwd: dir },
    );
    expect(fuzzy.text).toContain("src/greet.ts");

    const glob = await invokeTool(
      searchTool,
      { mode: "files", query: "*.tsx" },
      { cwd: dir },
    );
    expect(glob.text).toContain("src/App.tsx");

    const content = await invokeTool(
      searchTool,
      { mode: "content", query: "helloWorld", path: "src" },
      { cwd: dir },
    );
    expect(content.text).toContain("src/greet.ts:2:");

    const symbols = await invokeTool(
      searchTool,
      {
        mode: "symbols",
        path: "src",
        query: "Greeter",
        kind: "method",
      },
      { cwd: dir },
    );
    expect(symbols.text).toContain("src/greet.ts:7");
    expect(symbols.text).toContain("method Greeter.greet");

    const noMatch = await invokeTool(
      searchTool,
      { mode: "content", query: "doesNotExistAnywhere" },
      { cwd: dir },
    );
    expect(noMatch.text).toContain("No matches found");
  });
});
