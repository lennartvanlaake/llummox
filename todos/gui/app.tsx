import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { renderToStaticMarkup } from "react-dom/server";
import { Board } from "./board/board.tsx";
import { Layout } from "./board/layout.tsx";
import { loadTasks } from "./board/model.ts";
import type { Clients } from "../../shared/gui/utilities/events.ts";

export function createTodosApp(clients: Clients) {
  const app = new Hono();

  app.get("/", (c) =>
    c.html(
      "<!DOCTYPE html>" +
        renderToStaticMarkup(
          <Layout>
            <Board tasks={loadTasks()} />
          </Layout>,
        ),
    ),
  );

  app.get("/board", (c) =>
    c.html(renderToStaticMarkup(<Board tasks={loadTasks()} />)),
  );

  app.get("/events", (c) =>
    streamSSE(c, async (stream) => {
      clients.add(stream);
      await stream.writeSSE({
        event: "board",
        data: renderToStaticMarkup(<Board tasks={loadTasks()} />),
      });
      await new Promise<void>((resolve) => {
        stream.onAbort(resolve);
        if (stream.aborted) resolve();
      });
    }),
  );

  return app;
}