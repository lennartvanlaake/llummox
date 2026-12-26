import type { SubtasksRow } from "../../types.ts";
import { StatusBadge } from "./status-badge.tsx";

function pretty(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

export function SubtaskCard({ subtask }: { subtask: SubtasksRow }) {
  return (
    <details className="subtask" data-fold={`subtask:${subtask.id}`}>
      <summary>
        <span className="subtask-summary">
          <span className="order">#{subtask.order}</span>
          <span className="subtask-title">{subtask.title}</span>
          <StatusBadge status={subtask.status} />
        </span>
      </summary>
      <div className="subtask-body">
        <h4>Description</h4>
        <p className="pre-wrap">{subtask.description}</p>
        {subtask.kind ? (
          <>
            <h4>Kind</h4>
            <p>
              <code>{subtask.kind}</code>
            </p>
          </>
        ) : null}
        {subtask.schema ? (
          <>
            <h4>Schema</h4>
            <pre>
              <code>{subtask.schema}</code>
            </pre>
          </>
        ) : null}
        {subtask.input != null ? (
          <>
            <h4>Input</h4>
            <pre>
              <code>{subtask.input}</code>
            </pre>
          </>
        ) : null}
        {subtask.inputSchema ? (
          <>
            <h4>Input type</h4>
            <pre>
              <code>{subtask.inputSchema}</code>
            </pre>
          </>
        ) : null}
        <h4>Output</h4>
        {subtask.output != null ? (
          <pre>
            <code>{pretty(subtask.output)}</code>
          </pre>
        ) : (
          <p className="muted">No output yet.</p>
        )}
        {subtask.error ? (
          <>
            <h4>Error</h4>
            <p className="pre-wrap">{subtask.error}</p>
          </>
        ) : null}
        <small className="muted">
          ID: <code>{subtask.id}</code>
        </small>
      </div>
    </details>
  );
}
