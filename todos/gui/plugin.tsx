import { fileURLToPath } from "node:url";
import { setupDatabase } from "../db.ts";
import { createTodosApp } from "./app.tsx";
import { watchTaskEvents } from "./board/events.ts";
import { renderTaskEvents } from "./board/live.tsx";
import type { Clients } from "../../shared/gui/utilities/events.ts";
import type { Hono } from "hono";

export const todosPlugin = {
  mount: "/todos",
  name: "Todos",

  register(app: Hono, clients: Clients, _dbArg?: string) {
    const dbPath =
      process.env.TODO_DB ??
      process.env.TODO_GUI_DB ??
      fileURLToPath(new URL("../../todos.db", import.meta.url));

    setupDatabase(dbPath);

    // Event watcher — feeds SSE clients
    let refreshQueue = Promise.resolve();
    function refresh(events: any[]) {
      refreshQueue = refreshQueue
        .then(async () => {
          if (clients.size === 0) return;
          const html = renderTaskEvents(events);
          if (!html) return;
          await clients.push("task", html, events.at(-1)?.id);
        })
        .catch((error) => {
          console.error("Failed to push task events:", error);
        });
    }

    const stopWatching = watchTaskEvents(dbPath, refresh);

    // Mount the todos routes under /todos
    const todosApp = createTodosApp(clients);
    app.route("/todos", todosApp);

    console.log(`  Todos mounted at /todos (db: ${dbPath})`);
  },
};