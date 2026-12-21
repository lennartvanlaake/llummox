import type { ReactNode } from "react";
import { getActiveDbLabel } from "./db.ts";

type SubApp = {
  mount: string;
  name: string;
};

export function Layout({
  children,
  subApps,
  dbLabel,
  currentPath,
}: {
  children?: ReactNode;
  subApps: SubApp[];
  dbLabel?: string;
  currentPath?: string;
}) {
  const label = dbLabel ?? getActiveDbLabel();

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>llummox</title>
        <link rel="stylesheet" href="/static/oat.min.css" />
        <link rel="stylesheet" href="/static/app.css" />
      </head>
      <body>
        <nav className="app-nav">
          <h1>llummox</h1>
          {subApps.map(({ mount, name }) => (
            <a
              key={mount}
              href={mount}
              className={currentPath?.startsWith(mount) ? "active" : ""}
            >
              {name}
            </a>
          ))}
          <span className="spacer" />
          <a
            href="/db"
            className={currentPath === "/db" ? "active" : ""}
            title="Select database"
          >
            {label ? `DB: ${label}` : "Select DB"}
          </a>
        </nav>
        {children}
        <script src="/static/htmx.min.js" />
        <script src="/static/sse.js" />
        <script src="/static/fold.js" />
      </body>
    </html>
  );
}