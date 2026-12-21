import { renderToStaticMarkup } from "react-dom/server";
import { Layout } from "./layout.tsx";

type ArchiveDb = {
  name: string;
  path: string;
  meta: string;
};

export function renderDbSelector(
  archiveDbs: ArchiveDb[],
  archiveDir: string,
  subApps: { mount: string; name: string }[],
) {
  return (
    "<!DOCTYPE html>" +
    renderToStaticMarkup(
      <Layout subApps={subApps} currentPath="/db">
        <main className="db-selector">
          <h2>Select a Database</h2>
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
              <a
                key={db.name}
                href={`/db/select?path=${encodeURIComponent(db.path)}`}
                className="db-card"
              >
                <div className="db-name">{db.name}</div>
                {db.meta && <div className="db-meta">{db.meta}</div>}
                <div className="db-path">{db.path}</div>
              </a>
            ))
          )}
          <form
            className="custom-db"
            action="/db/select"
            method="GET"
            id="custom-db-form"
          >
            <label htmlFor="custom-db-input" className="muted">
              Or enter a custom path:
            </label>
            <input
              id="custom-db-input"
              name="path"
              type="text"
              placeholder="/absolute/path/to/traces.db"
            />
          </form>
          <script
            dangerouslySetInnerHTML={{
              __html:
                "document.getElementById('custom-db-form')" +
                ".addEventListener('submit',function(e){" +
                "var i=document.getElementById('custom-db-input');" +
                "if(!i.value.trim()){e.preventDefault();}})",
            }}
          />
        </main>
      </Layout>,
    )
  );
}