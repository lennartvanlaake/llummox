import { describe, expect, it } from "bun:test";
import { renderDbSelector } from "./db-selector.tsx";

describe("renderDbSelector (shared)", () => {
  it("renders a list of archive DBs as cards", () => {
    const html = renderDbSelector(
      [
        { name: "trace-01", path: "/archive/trace-01.db", meta: "fixture A · task1 · 2024" },
        { name: "trace-02", path: "/archive/trace-02.db", meta: "fixture B · task2 · 2025" },
      ],
      "/archive",
      [{ mount: "/traces", name: "Traces" }],
    );
    expect(html).toStartWith("<!DOCTYPE html>");
    expect(html).toContain("Select a Database");
    expect(html).toContain("/archive");
    expect(html).toContain('class="db-card"');
    expect(html).toContain("trace-01");
    expect(html).toContain("trace-02");
    expect(html).toContain("fixture A · task1 · 2024");
    expect(html).toContain('href="/db/select?path=%2Farchive%2Ftrace-01.db"');
  });

  it("shows the empty state when no DBs are found", () => {
    const html = renderDbSelector([], "/archive", []);
    expect(html).toContain("No archived databases found");
    expect(html).toContain("enter a custom path below");
  });

  it("includes a custom path form", () => {
    const html = renderDbSelector([], "/archive", []);
    expect(html).toContain("<form");
    expect(html).toContain('action="/db/select"');
    expect(html).toContain('name="path"');
    expect(html).toContain('placeholder="/absolute/path/to/traces.db"');
  });
});
