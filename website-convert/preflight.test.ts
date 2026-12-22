import { describe, expect, test } from "bun:test";
import { runPreflight } from "./preflight";
import type { ChatClient } from "../shared/agent/core/types";

const mockClient: ChatClient = {
  chat: async () => ({
    choices: [
      {
        index: 0,
        message: {
          role: "assistant" as const,
          content: JSON.stringify({
            tree: [
              {
                path: "plan.ts",
                count: 1,
                combinedSize: "2.1K",
                keyFile: "plan.ts",
              },
              {
                path: "config.ts",
                count: 1,
                combinedSize: "3.2K",
                keyFile: "config.ts",
              },
              {
                path: "*.ts",
                count: 3,
                combinedSize: "7.2K",
                keyFile: "preflight.ts",
              },
            ],
            summary: "5 TypeScript files in root, key config files listed explicitly.",
          }),
        },
      },
    ],
    usage: {},
    model: "mock",
  }),
};

describe("runPreflight", () => {
  test("returns a PreflightSummary with tree and summary", async () => {
    const result = await runPreflight(mockClient, "/tmp");
    expect(result).toHaveProperty("tree");
    expect(result).toHaveProperty("summary");
    expect(Array.isArray(result.tree)).toBe(true);
    expect(typeof result.summary).toBe("string");
  });
});

describe("end-to-end with website-convert dir", () => {
  test("produces a valid tree from the real project directory", async () => {
    const result = await runPreflight(mockClient, "./website-convert");
    expect(result.tree.length).toBeGreaterThan(0);
    expect(result.summary.length).toBeGreaterThan(0);
  });
});