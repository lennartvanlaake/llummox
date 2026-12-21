import { renderToStaticMarkup } from "react-dom/server";
import { Layout } from "./layout.tsx";
import { getActiveDbPath, getActiveDbLabel } from "./db.ts";

type SubApp = {
  mount: string;
  name: string;
};

export function landingPage(subApps: SubApp[]) {
  const dbPath = getActiveDbPath();
  const dbLabel = getActiveDbLabel();

  return (
    "<!DOCTYPE html>" +
    renderToStaticMarkup(
      <Layout subApps={subApps} currentPath="/">
        <main>
          <h2>Welcome</h2>
          {dbPath ? (
            <>
              <p>
                Active database: <code>{dbLabel}</code>
              </p>
              <p>
                <a href="/traces">View traces</a>
                {" · "}
                <a href="/db">Switch database</a>
              </p>
            </>
          ) : (
            <>
              <p>No database selected.</p>
              <p>
                <a href="/db" className="button">
                  Select a database to get started
                </a>
              </p>
            </>
          )}
        </main>
      </Layout>,
    )
  );
}