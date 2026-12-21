import { describe, expect, it } from "bun:test";
import { renderTraceView } from "./trace-viewer.tsx";

describe("renderTraceView", () => {
  const sampleProjects = [
    {
      projectId: "p1",
      unownedPhases: [],
      tasks: [
        {
          taskId: "t1",
          unownedPhases: [],
          subtasks: [
            {
              subtaskId: "s1",
              phases: [
                {
                  id: 1, sessionId: null, phase: "plan",
                  taskId: "t1", subtaskId: "s1", projectId: "p1",
                  model: "gpt-4", messages: "[]", response: "ok",
                  promptTokens: 10, completionTokens: 5, totalTokens: 15,
                  durationMs: 100, createdAt: 1,
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  it("renders a project → task → subtask tree", () => {
    const html = renderTraceView(sampleProjects as any, "test.db (1 call)");
    expect(html).toStartWith("<!DOCTYPE html>");
    expect(html).toContain("<h2>Trace Viewer</h2>");
    expect(html).toContain("Project: p1");
    expect(html).toContain("Task: t1");
    expect(html).toContain("Subtask: s1");
    expect(html).toContain("gpt-4");
    expect(html).toContain("plan");
    expect(html).toContain("100ms");
    expect(html).toContain("15t");
    expect(html).toContain("DB: test.db (1 call)");
    expect(html).toContain("fold-toggle");
  });

  it("shows empty message when no projects exist", () => {
    const html = renderTraceView([], "empty.db");
    expect(html).toContain("No traces found in this database.");
  });

  it("shows summary stats in the header", () => {
    const html = renderTraceView(sampleProjects as any, "x.db");
    expect(html).toContain("1 projects · 1 LLM calls");
  });

  it("links back to the DB selector", () => {
    const html = renderTraceView([], "x.db");
    expect(html).toContain('href="/db"');
    expect(html).toContain("Choose a different database");
  });
});
