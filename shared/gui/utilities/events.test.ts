import { describe, expect, it } from "bun:test";
import { createClients } from "./events.ts";

describe("createClients", () => {
  it("adds a client and pushes messages to it", async () => {
    const clients = createClients();
    const messages: { event: string; data: string; id?: string }[] = [];
    const client = {
      async writeSSE(msg: { event: string; data: string; id?: string }) { messages.push(msg); },
      onAbort(_: () => void) {},
    };
    clients.add(client);
    expect(clients.size).toBe(1);
    await clients.push("board", "<p>hello</p>");
    expect(messages).toEqual([{ event: "board", data: "<p>hello</p>" }]);
  });

  it("pushes to all connected clients", async () => {
    const clients = createClients();
    const m1: any[] = [];
    const m2: any[] = [];
    const c1 = { async writeSSE(msg: any) { m1.push(msg); }, onAbort(_: any) {} };
    const c2 = { async writeSSE(msg: any) { m2.push(msg); }, onAbort(_: any) {} };
    clients.add(c1);
    clients.add(c2);
    await clients.push("task", "<p>data</p>", 42);
    expect(m1).toHaveLength(1);
    expect(m1[0]!.id).toBe("42");
    expect(m2).toHaveLength(1);
    expect(m2[0]!.id).toBe("42");
  });

  it("removes a client on abort", () => {
    const clients = createClients();
    let onAbort: (() => void) | undefined;
    const client = {
      async writeSSE(_: any) {},
      onAbort(fn: () => void) { onAbort = fn; },
    };
    clients.add(client);
    expect(clients.size).toBe(1);
    onAbort!();
    expect(clients.size).toBe(0);
  });

  it("drops a client whose write fails", async () => {
    const clients = createClients();
    let calls = 0;
    clients.add({
      async writeSSE() { calls++; throw new Error("closed"); },
      onAbort(_: any) {},
    });
    await clients.push("task", "<p>one</p>");
    expect(clients.size).toBe(0);
    expect(calls).toBe(1);
  });

  it("skips push when no clients are connected", async () => {
    const clients = createClients();
    await clients.push("board", "<p>nobody</p>");
  });

  it("includes event id only when provided", async () => {
    const clients = createClients();
    const msgs: any[] = [];
    clients.add({
      async writeSSE(msg: any) { msgs.push(msg); },
      onAbort(_: any) {},
    });
    await clients.push("task", "<p>a</p>");
    expect(msgs[0]!.id).toBeUndefined();
    await clients.push("task", "<p>b</p>", 7);
    expect(msgs[1]!.id).toBe("7");
  });
});
