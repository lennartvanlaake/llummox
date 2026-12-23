import { describe, expect, test } from "bun:test";
import { WorkspaceStore } from "../../shared/agent/workspace/store";
import { renderDataTemplate } from "./utils";

describe("renderDataTemplate", () => {
  test("interpolates a workspace path as JSON", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: ["home", "about"] });

    const result = renderDataTemplate(
      "Source pages: ${workspace.tasks.research.output.pages}",
      store,
      "tasks.research.output",
    );

    expect(result).toBe('Source pages: [\n  "home",\n  "about"\n]');
  });

  test("keeps literal text and interpolates multiple values", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.initTask("target");
    store.setTaskOutput("research", { count: 2 });
    store.setTaskOutput("target", { file: "site.json" });

    const result = renderDataTemplate(
      "Found ${workspace.tasks.research.output.count} pages; target ${workspace.tasks.target.output.file}",
      store,
      ["tasks.research.output", "tasks.target.output"],
    );

    expect(result).toBe("Found 2 pages; target \"site.json\"");
  });

  test("rejects paths outside the declared scope", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const result = renderDataTemplate(
      "Secret: ${workspace.tasks.other.output}",
      store,
      "tasks.research.output",
    );

    expect(result).toContain("path not in subtask workspace scope");
    expect(result).not.toContain("Secret: [");
  });

  test("reports missing paths instead of throwing", () => {
    const store = new WorkspaceStore();

    const result = renderDataTemplate(
      "Value: ${workspace.tasks.missing.output}",
      store,
      ".",
    );

    expect(result).toContain("not found");
  });
});
