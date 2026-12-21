import { describe, expect, it, beforeEach } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Layout } from "./layout.tsx";
import { setActiveDbPath } from "./db.ts";

describe("Layout", () => {
  beforeEach(() => setActiveDbPath(undefined));

  it("renders the html shell with nav and scripts", () => {
    const html = renderToStaticMarkup(
      <Layout subApps={[{ mount: "/todos", name: "Todos" }]}>
        <p>hello</p>
      </Layout>,
    );

    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>llummox</title>");
    expect(html).toContain('<nav class="app-nav">');
    expect(html).toContain("<h1>llummox</h1>");
    expect(html).toContain('href="/todos"');
    expect(html).toContain("Todos");
    expect(html).toContain("hello");
    expect(html).toContain("/static/htmx.min.js");
    expect(html).toContain("/static/sse.js");
    expect(html).toContain("/static/fold.js");
  });

  it("marks the active nav link", () => {
    const html = renderToStaticMarkup(
      <Layout
        subApps={[
          { mount: "/todos", name: "Todos" },
          { mount: "/traces", name: "Traces" },
        ]}
        currentPath="/todos/board"
      >
        <p />
      </Layout>,
    );

    expect(html).toContain('href="/todos" class="active"');
    expect(html).toContain('href="/traces" class=""');
  });

  it("shows the db label when set via shared state", () => {
    setActiveDbPath("/archive/test.db");
    const html = renderToStaticMarkup(
      <Layout subApps={[]}>
        <p />
      </Layout>,
    );

    expect(html).toContain('href="/db"');
    expect(html).toContain("DB: test.db");
  });

  it("shows 'Select DB' when no database is active", () => {
    setActiveDbPath(undefined);
    const html = renderToStaticMarkup(
      <Layout subApps={[]}>
        <p />
      </Layout>,
    );

    expect(html).toContain("Select DB");
  });

  it("uses explicit dbLabel prop over shared state", () => {
    setActiveDbPath("/archive/shared.db");
    const html = renderToStaticMarkup(
      <Layout subApps={[]} dbLabel="explicit.db">
        <p />
      </Layout>,
    );

    expect(html).toContain("DB: explicit.db");
    expect(html).not.toContain("shared.db");
  });

  it("renders multiple sub-app links", () => {
    setActiveDbPath(undefined);
    const html = renderToStaticMarkup(
      <Layout
        subApps={[
          { mount: "/todos", name: "Todos" },
          { mount: "/traces", name: "Traces" },
          { mount: "/settings", name: "Settings" },
        ]}
      >
        <p />
      </Layout>,
    );

    expect(html).toContain('href="/todos"');
    expect(html).toContain('href="/traces"');
    expect(html).toContain('href="/settings"');
  });
});
