import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { invokeTool } from "../../testing";
import { makeTempDir, removeTempDir } from "../testHelpers";
import { applyTool } from "./editing/tool";
import { readTool } from "./read";

describe("read tool", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await makeTempDir("agent-read-");
  });

  afterEach(async () => {
    await removeTempDir(dir);
  });

  test("read symbol uses the AST", async () => {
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

    const symbol = await invokeTool(
      readTool,
      { path: "src/greet.ts", mode: "symbol", symbol: "Greeter.greet" },
      { cwd: dir },
    );
    expect(symbol.text).toContain("method Greeter.greet");
    expect(symbol.text).toContain("7\t  greet(name: string) {");
    expect(symbol.text).toContain("8\t    return name;");
    expect(symbol.text).toContain("9\t  }");
  });

  test("read filtered_html filters large HTML and supports selectors", async () => {
    const source = [
      "<!doctype html>",
      '<html lang="en"><body class="page">',
      "  <main id=\"content\">",
      "    <h1>Title</h1>",
      "    <p>Visible text.</p>",
      "    <script>alert('bad')</script>",
      "    <svg><text>icon</text></svg>",
      '    <img src="x.png" alt="Hero" aria-label="Hero image" data-x="1">',
      "  </main>",
      "</body></html>",
      "",
    ].join("\n");
    await invokeTool(
      applyTool,
      { operation: "create", path: "page.html", content: source },
      { cwd: dir },
    );

    const full = await invokeTool(
      readTool,
      { path: "page.html", mode: "filtered_html" },
      { cwd: dir },
    );
    expect(full.text).toContain("<!-- filtered HTML:");
    expect(full.text).toContain("<h1>Title</h1>");
    expect(full.text).toContain("Visible text.");
    expect(full.text).toContain('alt="Hero"');
    expect(full.text).toContain('aria-label="Hero image"');
    expect(full.text).not.toContain("<script");
    expect(full.text).not.toContain("<svg");
    expect(full.text).not.toContain("data-x");

    const selected = await invokeTool(
      readTool,
      { path: "page.html", mode: "filtered_html", selector: "h1" },
      { cwd: dir },
    );
    expect(selected.text).toContain("<h1>Title</h1>");
    expect(selected.text).not.toContain("Visible text.");

    const capped = await invokeTool(
      readTool,
      { path: "page.html", mode: "filtered_html", maxChars: 100 },
      { cwd: dir },
    );
    expect(capped.text.length).toBeLessThanOrEqual(100);
    expect(capped.text).toContain("truncated");
  });
});
