import { describe, expect, test } from "bun:test";
import { resolvePath, WorkspaceStore } from "./store";

// ── resolvePath ──

describe("resolvePath", () => {
  const root = {
    tasks: {
      research: {
        summary: "done",
        output: { pages: [{ url: "/a" }], layouts: [] },
        subtasks: [{ id: "st-1", output: { url: "/a" } }],
      },
    },
    originDir: "/test",
  };

  test("dot resolves to root", () => {
    const { target } = resolvePath(root, ".");
    expect(target).toBe(root);
  });

  test("empty string resolves to root", () => {
    const { target } = resolvePath(root, "");
    expect(target).toBe(root);
  });

  test("single key", () => {
    const { target } = resolvePath(root, "originDir");
    expect(target).toBe("/test");
  });

  test("nested dot path", () => {
    const { target, keys } = resolvePath(root, "tasks.research.output");
    expect(keys).toEqual(["tasks", "research", "output"]);
    expect(target).toBe(root.tasks.research.output);
  });

  test("bracket array access", () => {
    const { target, keys } = resolvePath(
      root,
      "tasks.research.subtasks[0].output",
    );
    expect(keys).toEqual(["tasks", "research", "subtasks", "0", "output"]);
    expect(target).toBe(root.tasks.research.subtasks[0]!.output);
  });

  test("throws on null/undefined intermediate", () => {
    expect(() => resolvePath(root, "tasks.missing.key")).toThrow(
      /key "missing" not found/,
    );
  });
});

// ── WorkspaceStore ──

describe("WorkspaceStore", () => {
  test("initializes from data", () => {
    const store = new WorkspaceStore({ originDir: "/test", count: 42 });
    expect(store.get("originDir")).toBe("/test");
    expect(store.get("count")).toBe(42);
    expect(store.has("originDir")).toBe(true);
    expect(store.has("missing")).toBe(false);
  });

  test("ensures tasks namespace exists", () => {
    const store = new WorkspaceStore();
    expect(store.get("tasks")).toEqual({});
  });

  test("set stores value and metadata", () => {
    const store = new WorkspaceStore();
    store.set("research", { pages: [] }, "type Schema = { pages: string[] }");
    expect(store.get("research")).toEqual({ pages: [] });
  });

  test("keys lists root-level keys", () => {
    const store = new WorkspaceStore({ a: 1, b: 2 });
    store.set("c", 3, "number");
    expect(store.keys().sort()).toEqual(["a", "b", "c", "tasks"]);
  });

  // ── Task records ──

  test("initTask creates an empty task record", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    const tasks = store.get("tasks") as Record<string, unknown>;
    expect(tasks.research).toEqual({
      summary: "",
      output: null,
      subtasks: [],
    });
  });

  test("initTask is idempotent", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.initTask("research");
    const tasks = store.get("tasks") as Record<string, unknown>;
    expect(tasks.research).toEqual({
      summary: "",
      output: null,
      subtasks: [],
    });
  });

  test("pushSubtask appends to the task record", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.pushSubtask("research", {
      id: "st-1",
      title: "analyze",
      kind: "page",
      output: { url: "/a" },
    });
    const tasks = store.get("tasks") as Record<string, unknown>;
    expect((tasks.research as any).subtasks).toHaveLength(1);
    expect((tasks.research as any).subtasks[0].title).toBe("analyze");
  });

  test("pushSubtask throws for uninitialized task", () => {
    const store = new WorkspaceStore();
    expect(() =>
      store.pushSubtask("missing", {
        id: "st-1",
        title: "x",
        kind: "page",
        output: {},
      }),
    ).toThrow(/not initialized/);
  });

  test("setTaskOutput stores output", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: ["a", "b"] });
    const tasks = store.get("tasks") as Record<string, unknown>;
    expect((tasks.research as any).output).toEqual({ pages: ["a", "b"] });
  });

  test("setTaskSummary stores summary", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskSummary("research", "Analyzed 2 pages");
    const tasks = store.get("tasks") as Record<string, unknown>;
    expect((tasks.research as any).summary).toBe("Analyzed 2 pages");
  });

  // ── Scoped views ──

  test("createScope returns a read-only proxy at the given path", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: ["a", "b"], count: 2 });

    const scope = store.createScope("tasks.research.output") as any;
    expect(scope.pages).toEqual(["a", "b"]);
    expect(scope.count).toBe(2);
  });

  test("scoped proxy is read-only", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const scope = store.createScope("tasks.research.output") as any;
    expect(() => {
      scope.pages = ["x"];
    }).toThrow(/read-only/);
    expect(() => {
      scope.newKey = "x";
    }).toThrow(/read-only/);
  });

  test("scoped proxy throws on missing key with helpful message", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const scope = store.createScope("tasks.research.output") as any;
    expect(() => scope.missing).toThrow(
      /workspace\.missing is not available.*Scope: "tasks\.research\.output"/,
    );
  });

  test("full access scope with '.'", () => {
    const store = new WorkspaceStore({ originDir: "/test" });
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const full = store.createScope(".") as any;
    expect(full.originDir).toBe("/test");
    expect(full.tasks.research.output).toEqual({ pages: [] });
  });

  test("scoped proxy handles 'then' and 'toJSON' gracefully", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const scope = store.createScope("tasks.research.output") as any;
    expect(scope.then).toBeUndefined();
    expect(scope.toJSON).toBeUndefined();
  });

  test("merged scope combines multiple paths", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: ["a"], layouts: ["blog"] });
    store.initTask("target");
    store.setTaskOutput("target", { files: ["f1"], layouts: ["default"] });

    const merged = store.createScope([
      "tasks.research.output",
      "tasks.target.output",
    ]) as any;

    // First path's unique keys
    expect(merged.pages).toEqual(["a"]);
    // Second path's unique keys
    expect(merged.files).toEqual(["f1"]);
    // Conflict: later path wins
    expect(merged.layouts).toEqual(["default"]);
  });

  test("merged scope is read-only", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: [] });

    const merged = store.createScope(["tasks.research.output"]) as any;
    expect(() => {
      merged.pages = ["x"];
    }).toThrow(/read-only/);
  });

  test("scalar scope returns the value directly", () => {
    const store = new WorkspaceStore();
    store.set("name", "hello", "string");
    const scope = store.createScope("name") as any;
    expect(scope).toBe("hello");
  });

  // ── Serialization ──

  test("serialize and deserialize round-trips", () => {
    const store = new WorkspaceStore({ originDir: "/test" });
    store.set("research", { pages: [] }, "type Schema = { pages: string[] }", "research-task");
    store.initTask("build");
    store.setTaskOutput("build", { files: [] });

    const serialized = store.serialize();
    expect(serialized.originDir).toBeDefined();
    expect(serialized.research).toBeDefined();
    expect(serialized.research!.producedBy).toBe("research-task");

    // Fresh store loads serialized data
    const store2 = new WorkspaceStore();
    store2.deserialize(serialized);
    expect(store2.get("originDir")).toBe("/test");
    expect((store2.get("research") as any).pages).toEqual([]);
  });
});
