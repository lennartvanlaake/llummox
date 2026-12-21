import { describe, expect, it, beforeEach } from "bun:test";
import { landingPage } from "./app.tsx";
import { setActiveDbPath } from "./db.ts";

describe("landingPage", () => {
  beforeEach(() => setActiveDbPath(undefined));

  it("shows welcome text and 'Select a database' when none is active", () => {
    const html = landingPage([{ mount: "/todos", name: "Todos" }]);

    expect(html).toStartWith("<!DOCTYPE html>");
    expect(html).toContain("<h2>Welcome</h2>");
    expect(html).toContain("No database selected");
    expect(html).toContain('href="/db"');
  });

  it("shows active database info when one is selected", () => {
    setActiveDbPath("/archive/test.db");
    const html = landingPage([{ mount: "/traces", name: "Traces" }]);

    expect(html).toContain("Active database:");
    expect(html).toContain("test.db");
    expect(html).toContain('href="/traces"');
    expect(html).toContain('href="/db"');
    expect(html).not.toContain("No database selected");
  });
});
