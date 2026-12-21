import { describe, expect, test } from "bun:test";
import Database from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LlamaClient } from "./llama";
import { jsonResponse } from "../testHelpers";
import { setupSharedDb, hasDb } from "../../db/db";

describe("LlamaClient", () => {
  test("auto-detects the model and sends a chat completion", async () => {
    const requests: Array<{ url: string; body: any }> = [];
    const client = new LlamaClient({
      baseUrl: "http://llama.test:8080/v1",
      retries: 0,
      fetch: async (input, init) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ url, body });

        if (url.endsWith("/models")) {
          return jsonResponse({ data: [{ id: "qwen-test" }] });
        }
        return jsonResponse({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "hello" },
            },
          ],
        });
      },
    });

    const response = await client.chat([
      { role: "user", content: "hi" },
    ]);

    expect(response.choices[0]?.message.content).toBe("hello");
    expect(requests[0]?.url).toBe("http://llama.test:8080/v1/models");
    expect(requests[1]?.body.model).toBe("qwen-test");
    expect(requests[1]?.body.messages).toEqual([
      { role: "user", content: "hi" },
    ]);
    expect(requests[1]?.body.stream).toBe(false);
  });

  test("retries a 5xx response once", async () => {
    let calls = 0;
    const client = new LlamaClient({
      baseUrl: "http://llama.test:8080/v1",
      model: "test",
      retries: 1,
      fetch: async () => {
        calls++;
        if (calls === 1) {
          return jsonResponse({ error: "boom" }, 500);
        }
        return jsonResponse({
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "ok" },
            },
          ],
        });
      },
    });

    const response = await client.chat([
      { role: "user", content: "hi" },
    ]);

    expect(calls).toBe(2);
    expect(response.choices[0]?.message.content).toBe("ok");
  });

  test("chat with trace set writes to llm_calls", async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "llama-trace-")), "test.db");
    const conn = new Database(dbPath, { strict: true });
    conn.run("PRAGMA foreign_keys = ON");
    setupSharedDb(conn);

    const client = new LlamaClient({
      baseUrl: "http://llama.test:8080/v1",
      model: "trace-test",
      retries: 0,
      fetch: async () =>
        jsonResponse({
          model: "trace-test",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "traced reply" },
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        }),
    });

    client.setTrace({ sessionId: "test-ses", phase: "execute", taskId: "t-1", subtaskId: "s-1" });
    await client.chat([{ role: "user", content: "trace me" }]);

    const rows = conn.query("SELECT * FROM llm_calls").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0].sessionId).toBe("test-ses");
    expect(rows[0].phase).toBe("execute");
    expect(rows[0].taskId).toBe("t-1");
    expect(rows[0].subtaskId).toBe("s-1");
    expect(rows[0].model).toBe("trace-test");
    expect(rows[0].promptTokens).toBe(5);
    expect(rows[0].completionTokens).toBe(3);
    expect(rows[0].totalTokens).toBe(8);
    expect(rows[0].durationMs).toBeGreaterThanOrEqual(0);
    expect(rows[0].messages).toContain("trace me");
    expect(rows[0].response).toContain("traced reply");

    conn.close();
    rmSync(dbPath, { force: true });
  });

  test("chat without trace set does not write to llm_calls", async () => {
    const dbPath = join(mkdtempSync(join(tmpdir(), "llama-notrace-")), "test.db");
    const conn = new Database(dbPath, { strict: true });
    conn.run("PRAGMA foreign_keys = ON");
    setupSharedDb(conn);

    const client = new LlamaClient({
      baseUrl: "http://llama.test:8080/v1",
      model: "no-trace",
      retries: 0,
      fetch: async () =>
        jsonResponse({
          choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
        }),
    });

    // No setTrace call
    await client.chat([{ role: "user", content: "do not trace" }]);

    const rows = conn.query("SELECT * FROM llm_calls").all() as Record<string, unknown>[];
    expect(rows).toHaveLength(0);

    conn.close();
    rmSync(dbPath, { force: true });
  });
});
