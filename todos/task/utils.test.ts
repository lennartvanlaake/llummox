import { describe, expect, test } from "bun:test";
import { WorkspaceStore } from "../../shared/agent/workspace/store";
import {
  declaredInputKeys,
  resolveInput,
  validateInputKeys,
} from "./utils";

describe("resolveInput", () => {
  test("resolves a workspace reference to its value", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { city: "Berlin" });

    const result = resolveInput(
      '{ "city": "${workspace.tasks.research.output.city}" }',
      store,
    );

    expect(result).toEqual({ city: "Berlin" });
  });

  test("keeps literals and resolves multiple references", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.initTask("target");
    store.setTaskOutput("research", { count: 2 });
    store.setTaskOutput("target", { file: "site.json" });

    const result = resolveInput(
      '{ "count": "${workspace.tasks.research.output.count}", "file": "${workspace.tasks.target.output.file}", "limit": 10 }',
      store,
    );

    expect(result).toEqual({ count: 2, file: "site.json", limit: 10 });
  });

  test("resolves references to not-yet-produced outputs at worker runtime", () => {
    const store = new WorkspaceStore();
    store.initTask("research");
    store.setTaskOutput("research", { pages: ["home"] });

    const result = resolveInput(
      '{ "pages": "${workspace.tasks.research.output.pages}" }',
      store,
    );

    expect(result).toEqual({ pages: ["home"] });
  });

  test("throws on missing paths", () => {
    const store = new WorkspaceStore();

    expect(() =>
      resolveInput('{ "value": "${workspace.tasks.missing.output}" }', store),
    ).toThrow(/not found/);
  });

  test("empty input resolves to an empty object", () => {
    expect(resolveInput("", undefined)).toEqual({});
  });
});

describe("validateInputKeys", () => {
  test("extracts declared keys from a TS declaration", () => {
    expect(
      declaredInputKeys("declare const data: { city: string; count?: number }"),
    ).toEqual(["city", "count"]);
  });

  test("accepts matching keys", () => {
    expect(() =>
      validateInputKeys(
        { city: "Berlin", count: 2 },
        "declare const data: { city: string; count?: number }",
      ),
    ).not.toThrow();
  });

  test("rejects missing and extra keys", () => {
    expect(() =>
      validateInputKeys(
        { city: "Berlin", extra: 1 },
        "declare const data: { city: string; count: number }",
      ),
    ).toThrow(/Missing: \[count\]. Extra: \[extra\]/);
  });
});
