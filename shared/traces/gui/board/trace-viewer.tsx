import { renderToStaticMarkup } from "react-dom/server";
import { Layout } from "../../../gui/layout.tsx";
import type { PhaseRecord, ProjectGroup, TaskGroup, SubtaskGroup } from "./model.ts";

function formatTokens(n: number | null): string {
  if (n === null || n === 0) return "";
  if (n > 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatDuration(ms: number | null): string {
  if (ms === null) return "";
  if (ms > 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

function PhaseDetail({ phase }: { phase: PhaseRecord }) {
  const msgPreview = (() => {
    try {
      const msgs = JSON.parse(phase.messages);
      return JSON.stringify(msgs, null, 2);
    } catch {
      return phase.messages;
    }
  })();
  const respPreview = (() => {
    try {
      const parsed = JSON.parse(phase.response);
      // Try to extract content from OpenAI-style response
      const content = parsed?.choices?.[0]?.message?.content;
      if (content) return content.length > 2000 ? content.slice(0, 2000) + "\n..." : content;
      return JSON.stringify(parsed, null, 2);
    } catch {
      return phase.response.length > 2000
        ? phase.response.slice(0, 2000) + "\n..."
        : phase.response;
    }
  })();

  return (
    <div className="phase-detail fold-body">
      <details>
        <summary>Messages ({phase.messages.length} chars)</summary>
        <pre>{msgPreview}</pre>
      </details>
      <details>
        <summary>Response ({phase.response.length} chars)</summary>
        <pre>{respPreview}</pre>
      </details>
    </div>
  );
}

function PhaseRow({ phase }: { phase: PhaseRecord }) {
  return (
    <>
      <div
        className="phase-row fold-toggle"
      >
        <span className="phase-name">{phase.phase}</span>
        <span className="phase-model">{phase.model ?? "—"}</span>
        <span className="phase-stats">
          {formatDuration(phase.durationMs)}
          {phase.totalTokens ? ` · ${formatTokens(phase.totalTokens)}t` : ""}
          {phase.promptTokens
            ? ` (${formatTokens(phase.promptTokens)}↑ ${formatTokens(phase.completionTokens ?? 0)}↓)`
            : ""}
        </span>
      </div>
      <PhaseDetail phase={phase} />
    </>
  );
}

function SubtaskView({ subtask }: { subtask: SubtaskGroup }) {
  return (
    <>
      <div
        className="task-header fold-toggle"
        style={{ paddingLeft: "2.25rem", fontStyle: "italic" }}
      >
        <span>Subtask: {subtask.subtaskId}</span>
        <span className="meta">{subtask.phases.length} phases</span>
      </div>
      <div className="phase-list fold-body">
        {subtask.phases.map((p) => (
          <PhaseRow key={p.id} phase={p} />
        ))}
      </div>
    </>
  );
}

function TaskView({ task }: { task: TaskGroup }) {
  const allPhases = [
    ...task.unownedPhases,
    ...task.subtasks.flatMap((s) => s.phases),
  ];
  const totalTokens = allPhases.reduce(
    (sum, p) => sum + (p.totalTokens ?? 0),
    0,
  );
  const totalDuration = allPhases.reduce(
    (sum, p) => sum + (p.durationMs ?? 0),
    0,
  );

  return (
    <div className="task-group">
      <div
        className="task-header fold-toggle"
      >
        <span>Task: {task.taskId}</span>
        <span className="meta">
          {allPhases.length} calls
          {totalTokens ? ` · ${formatTokens(totalTokens)}t` : ""}
          {totalDuration ? ` · ${formatDuration(totalDuration)}` : ""}
        </span>
      </div>
      <div className="fold-body">
        {task.unownedPhases.map((p) => (
          <PhaseRow key={p.id} phase={p} />
        ))}
        {task.subtasks.map((s) => (
          <SubtaskView key={s.subtaskId} subtask={s} />
        ))}
      </div>
    </div>
  );
}

function ProjectView({ project }: { project: ProjectGroup }) {
  const allPhases = [
    ...project.unownedPhases,
    ...project.tasks.flatMap((t) => [
      ...t.unownedPhases,
      ...t.subtasks.flatMap((s) => s.phases),
    ]),
  ];
  const totalTokens = allPhases.reduce(
    (sum, p) => sum + (p.totalTokens ?? 0),
    0,
  );
  const totalDuration = allPhases.reduce(
    (sum, p) => sum + (p.durationMs ?? 0),
    0,
  );

  return (
    <div className="project-group">
      <div
        className="project-header fold-toggle"
      >
        <span>Project: {project.projectId}</span>
        <span className="meta">
          {project.tasks.length} tasks · {allPhases.length} calls
          {totalTokens ? ` · ${formatTokens(totalTokens)}t` : ""}
          {totalDuration ? ` · ${formatDuration(totalDuration)}` : ""}
        </span>
      </div>
      <div className="fold-body">
        {project.unownedPhases.map((p) => (
          <PhaseRow key={p.id} phase={p} />
        ))}
        {project.tasks.map((t) => (
          <TaskView key={t.taskId} task={t} />
        ))}
      </div>
    </div>
  );
}

export function renderTraceView(
  projects: ProjectGroup[],
  dbLabel: string,
) {
  const totalCalls = projects.reduce(
    (s, p) =>
      s +
      p.unownedPhases.length +
      p.tasks.reduce(
        (ts, t) =>
          ts +
          t.unownedPhases.length +
          t.subtasks.reduce((ss, st) => ss + st.phases.length, 0),
        0,
      ),
    0,
  );

  return (
    "<!DOCTYPE html>" +
    renderToStaticMarkup(
      <Layout
        subApps={[{ mount: "/traces", name: "Traces" }]}
        dbLabel={dbLabel}
      >
        <main>
          <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: "1rem" }}>
            <h2>Trace Viewer</h2>
            <small className="muted">
              {projects.length} projects · {totalCalls} LLM calls
            </small>
          </header>
          {projects.length === 0 ? (
            <div className="db-none">
              No traces found in this database.
            </div>
          ) : (
            projects.map((p) => <ProjectView key={p.projectId} project={p} />)
          )}
          <p style={{ marginTop: "1rem" }}>
            <a href="/db">&larr; Choose a different database</a>
          </p>
        </main>
        <script
          dangerouslySetInnerHTML={{
            __html: `
document.addEventListener('click', function(e) {
  var el = e.target.closest('.fold-toggle');
  if (!el) return;
  var body = el.nextElementSibling;
  if (!body || !body.classList.contains('fold-body')) return;
  body.classList.toggle('open');
  el.classList.toggle('open');
});
`.trim(),
          }}
        />
      </Layout>,
    )
  );
}