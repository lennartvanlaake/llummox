import { renderToStaticMarkup } from "react-dom/server";
import { Layout } from "../../../gui/layout.tsx";

export function renderDbSelector(
  archiveDbs: { name: string; path: string; meta: string }[],
  archiveDir: string,
) {
  return (
    "<!DOCTYPE html>" +
    renderToStaticMarkup(
      <Layout subApps={[{ mount: "/traces", name: "Traces" }]}>
        <main className="db-selector">
          <h2>Select a Trace Database</h2>
          <p className="muted">
            Archived checkpoints from <code>{archiveDir}</code>
          </p>
          {archiveDbs.length === 0 ? (
            <div className="db-none">
              No archived databases found. Run an integration test first, or
              enter a custom path below.
            </div>
          ) : (
            archiveDbs.map((db) => (
              <a key={db.name} href={`/traces/view?db=${encodeURIComponent(db.path)}`} className="db-card">
                <div className="db-name">{db.name}</div>
                {db.meta && <div className="db-meta">{db.meta}</div>}
                <div className="db-path">{db.path}</div>
              </a>
            ))
          )}
          <form
            className="custom-db"
            action="/traces/view"
            method="GET"
            onsubmit="if(!this.db.value.trim()){event.preventDefault();return false}"
          >
            <label htmlFor="custom-db-input" className="muted">
              Or enter a custom path:
            </label>
            <input
              id="custom-db-input"
              name="db"
              type="text"
              placeholder="/absolute/path/to/traces.db"
            />
          </form>
        </main>
      </Layout>,
    )
  );
}