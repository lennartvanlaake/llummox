import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { invokeTool } from "../../../testing";
import { makeTempDir, removeTempDir } from "../../testHelpers";
import { applyTool } from "./tool";

describe("apply tool", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("agent-apply-");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  test("create refuses an existing file and overwrite replaces it", async () => {
    await invokeTool(
      applyTool,
      { operation: "create", path: "notes/a.txt", content: "first" },
      { cwd: dir },
    );

    const duplicate = await invokeTool(
      applyTool,
      { operation: "create", path: "notes/a.txt", content: "second" },
      { cwd: dir },
    );
    expect(duplicate.result.isError).toBe(true);
    expect(duplicate.text).toContain("already exists");

    const overwritten = await invokeTool(
      applyTool,
      { operation: "overwrite", path: "notes/a.txt", content: "second" },
      { cwd: dir },
    );
    expect(overwritten.text).toContain("Overwrote");
    expect(await readFile(join(dir, "notes/a.txt"), "utf8")).toBe("second");
  });

  test("exact replace requires one unique match", async () => {
    await invokeTool(
      applyTool,
      { operation: "create", path: "notes/a.txt", content: "same\nsame\n" },
      { cwd: dir },
    );

    const result = await invokeTool(
      applyTool,
      {
        operation: "replace",
        path: "notes/a.txt",
        oldText: "same",
        newText: "different",
      },
      { cwd: dir },
    );
    expect(result.result.isError).toBe(true);
    expect(result.text).toContain("appears 2 times");
    expect(await readFile(join(dir, "notes/a.txt"), "utf8")).toBe(
      "same\nsame\n",
    );
  });

  test("replace_definition preserves docs and export", async () => {
    const source = [
      "/** docs */",
      "export function helloWorld(name: string): string {",
      '  return "hi " + name;',
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/greet.ts", content: source },
      { cwd: dir },
    );

    const replacement = [
      "function helloWorld(name: string) {",
      "  return `hello ${name}`;",
      "}",
    ].join("\n");
    const result = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/greet.ts",
        symbol: "helloWorld",
        kind: "function",
        replacement,
      },
      { cwd: dir },
    );
    expect(result.result.isError).toBeFalsy();
    expect(result.text).toContain("replaced function helloWorld");

    const text = await readFile(join(dir, "src/greet.ts"), "utf8");
    expect(text).toContain("/** docs */");
    expect(text).toContain("export function helloWorld");
    expect(text).toContain("return `hello ${name}`;");
  });

  test("replace_definition preserves decorators and class wrappers", async () => {
    const source = [
      "@sealed",
      "export default class A {",
      "  @log",
      "  method(x: number) { return x; }",
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/a.ts", content: source },
      { cwd: dir },
    );

    const methodResult = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/a.ts",
        symbol: "A.method",
        kind: "method",
        replacement: [
          "method(x: number) {",
          "  return x * 2;",
          "}",
        ].join("\n"),
      },
      { cwd: dir },
    );
    expect(methodResult.result.isError).toBeFalsy();
    expect(await readFile(join(dir, "src/a.ts"), "utf8")).toContain("@log");

    const classResult = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/a.ts",
        symbol: "A",
        kind: "class",
        replacement: [
          "class A {",
          "  method(x: number) { return x * 3; }",
          "}",
        ].join("\n"),
      },
      { cwd: dir },
    );
    expect(classResult.result.isError).toBeFalsy();

    const text = await readFile(join(dir, "src/a.ts"), "utf8");
    expect(text).toContain("@sealed");
    expect(text).toContain("export default class A");
    expect(text).toContain("return x * 3;");
  });

  test("replace_definition works in TSX", async () => {
    const source = [
      'import { useState } from "react";',
      "",
      "export function App() {",
      "  return <div>hello</div>;",
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/App.tsx", content: source },
      { cwd: dir },
    );

    const result = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/App.tsx",
        symbol: "App",
        replacement: [
          "function App() {",
          "  return <main>hi</main>;",
          "}",
        ].join("\n"),
      },
      { cwd: dir },
    );
    expect(result.result.isError).toBeFalsy();

    const text = await readFile(join(dir, "src/App.tsx"), "utf8");
    expect(text).toContain('import { useState } from "react";');
    expect(text).toContain("export function App");
    expect(text).toContain("<main>hi</main>");
  });

  test("ambiguous symbols return candidates and qualified names work", async () => {
    const source = [
      "class A {",
      "  method() {}",
      "}",
      "class B {",
      "  method() {}",
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/defs.ts", content: source },
      { cwd: dir },
    );

    const ambiguous = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/defs.ts",
        symbol: "method",
        replacement: "method() { return 1; }",
      },
      { cwd: dir },
    );
    expect(ambiguous.result.isError).toBe(true);
    expect(ambiguous.text).toContain("Ambiguous symbol");
    expect(ambiguous.text).toContain("A.method");
    expect(ambiguous.text).toContain("B.method");

    const qualified = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/defs.ts",
        symbol: "A.method",
        replacement: "method() { return 1; }",
      },
      { cwd: dir },
    );
    expect(qualified.result.isError).toBeFalsy();
  });

  test("a syntax-breaking replacement leaves the file unchanged", async () => {
    const source = [
      "export function helloWorld() {",
      "  return 1;",
      "}",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/greet.ts", content: source },
      { cwd: dir },
    );

    const result = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/greet.ts",
        symbol: "helloWorld",
        replacement: "function helloWorld( {",
      },
      { cwd: dir },
    );
    expect(result.result.isError).toBe(true);
    expect(result.text).toContain("syntax error");
    expect(await readFile(join(dir, "src/greet.ts"), "utf8")).toBe(source);
  });

  test("unsupported files fall back to exact replace", async () => {
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/page.md", content: "# hello\n" },
      { cwd: dir },
    );

    const result = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/page.md",
        symbol: "page",
        replacement: "page",
      },
      { cwd: dir },
    );
    expect(result.result.isError).toBe(true);
    expect(result.text).toContain('Use apply operation "replace"');
  });

  test("preserves CRLF and Unicode in AST replacements", async () => {
    const source =
      [
        "/** 日本語 */",
        "export function hello(name: string) {",
        '  return "こんにちは " + name;',
        "}",
      ].join("\r\n") + "\r\n";
    await invokeTool(
      applyTool,
      { operation: "create", path: "src/unicode.ts", content: source },
      { cwd: dir },
    );

    const replacement = [
      "function hello(name: string) {",
      '  return "やあ " + name;',
      "}",
    ].join("\r\n");
    const result = await invokeTool(
      applyTool,
      {
        operation: "replace_definition",
        path: "src/unicode.ts",
        symbol: "hello",
        replacement,
      },
      { cwd: dir },
    );
    expect(result.result.isError).toBeFalsy();

    const text = await readFile(join(dir, "src/unicode.ts"), "utf8");
    expect(text).toContain("/** 日本語 */");
    expect(text).toContain("export function hello");
    expect(text).toContain('return "やあ " + name;');
    expect(text.includes("\r\n")).toBe(true);
  });
});
