import { describe, expect, it, beforeEach } from "bun:test";
import { setActiveDbPath, getActiveDbPath, getActiveDbLabel } from "./db.ts";

describe("shared DB state", () => {
  beforeEach(() => setActiveDbPath(undefined));

  it("starts undefined", () => {
    expect(getActiveDbPath()).toBeUndefined();
    expect(getActiveDbLabel()).toBeUndefined();
  });

  it("stores and retrieves the path", () => {
    setActiveDbPath("/some/path/traces.db");
    expect(getActiveDbPath()).toBe("/some/path/traces.db");
  });

  it("derives label from the filename", () => {
    setActiveDbPath("/archive/test-01.db");
    expect(getActiveDbLabel()).toBe("test-01.db");
  });

  it("returns undefined label after clearing", () => {
    setActiveDbPath("/foo.db");
    setActiveDbPath(undefined);
    expect(getActiveDbLabel()).toBeUndefined();
  });
});
