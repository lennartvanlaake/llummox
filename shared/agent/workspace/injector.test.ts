import { describe, expect, test } from "bun:test";
import { WorkspaceStore } from "./store";
import { renderScopeDeclaration } from "./injector";

describe("renderScopeDeclaration", () => {
  test("single path with output", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [], count: 5 });

    const result = renderScopeDeclaration(store, "tasks.research.output", "build");
    expect(result).toContain('scoped to "tasks.research.output"');
    expect(result).toContain("pages");
    expect(result).toContain("count");
    expect(result).toContain('Current task: "build"');
  });

  test("full access scope lists tasks and project keys", () => {
    const store = new WorkspaceStore({ originDir: "/test", version: 2 });
    store.initTask("research");
    store.initTask("build");

    const result = renderScopeDeclaration(store, ".");
    expect(result).toContain("full (read-only)");
    expect(result).toContain("Available tasks: research, build");
    expect(result).toContain("Project data keys: originDir, version");
    expect(result).toContain("tasks.research.output: no output yet");
    expect(result).toContain("tasks.build.output: no output yet");
  });

  test("full access scope describes available task outputs", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const result = renderScopeDeclaration(store, ".");
    expect(result).toContain("tasks.research.output:");
    expect(result).toContain("pages: unknown[]");
  });

  test("array scope lists each path", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });
    store.initTask("target");
    store.setTaskOutput("target", { files: [] });

    const result = renderScopeDeclaration(store, [
      "tasks.research.output",
      "tasks.target.output",
    ]);
    expect(result).toContain("tasks.research.output");
    expect(result).toContain("tasks.target.output");
    expect(result).toContain("pages");
    expect(result).toContain("files");
  });

  test("handles empty workspace gracefully", () => {
    const store = new WorkspaceStore();
    const result = renderScopeDeclaration(store, ".");
    expect(result).toContain("full (read-only)");
  });

  test("unknown path returns path info without type", () => {
    const store = new WorkspaceStore();
    const result = renderScopeDeclaration(store, "tasks.missing.output");
    expect(result).toContain('scoped to "tasks.missing.output"');
  });
});
