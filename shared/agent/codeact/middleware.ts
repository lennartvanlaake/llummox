import type {
  CodeBlock,
  CodeExecutionResult,
  ToolOutput,
  ToolResult,
} from "../core/types";
import type { AnyTool } from "../core/types";

// ── Shared history ──

export type ToolHistoryEntry = {
  type: "tool";
  name: string;
  jsName: string;
  args: unknown;
  result?: ToolResult;
  error?: string;
  durationMs: number;
  timestamp: number;
};

export type BlockHistoryEntry = {
  type: "block";
  code: string;
  result?: CodeExecutionResult;
  timestamp: number;
};

export type HistoryEntry = ToolHistoryEntry | BlockHistoryEntry;

export type MiddlewareHistory = {
  entries: HistoryEntry[];
  /** Count tool calls by name in the last N entries (0 = all). */
  toolCallCount(name: string, withinLast?: number): number;
  /** Consecutive calls to the same tool at the end of history. */
  consecutiveToolCalls(name: string): number;
  record(entry: HistoryEntry): void;
};

export function createMiddlewareHistory(): MiddlewareHistory {
  const entries: HistoryEntry[] = [];

  return {
    entries,
    toolCallCount(name: string, withinLast = 0) {
      const slice = withinLast > 0 ? entries.slice(-withinLast) : entries;
      return slice.filter(
        (e): e is ToolHistoryEntry => e.type === "tool" && e.name === name,
      ).length;
    },
    consecutiveToolCalls(name: string) {
      let count = 0;
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (!e || e.type !== "tool" || e.name !== name) {
          break;
        }
        count++;
      }
      return count;
    },
    record(entry: HistoryEntry) {
      entries.push(entry);
    },
  };
}

// ── Block middleware ──

export type BlockMiddlewareContext = {
  block: CodeBlock;
  history: MiddlewareHistory;
  state: Record<string, unknown>;
  warn: (message: string) => void;
  /** Prevent the block from executing. The observation will show the warning. */
  blockCode: (reason: string) => void;
  /** Signal the loop to stop the run after this block. */
  stop: () => void;
};

export type BlockMiddleware = (
  ctx: BlockMiddlewareContext,
  next: () => Promise<CodeExecutionResult>,
) => Promise<CodeExecutionResult>;

// ── Tool middleware ──

export type ToolMiddlewareContext = {
  tool: AnyTool;
  jsName: string;
  args: unknown;
  history: MiddlewareHistory;
  warn: (message: string) => void;
  /** Prevent the tool from executing. Throws a BlockedToolCall error. */
  block: (reason: string) => void;
};

export type ToolMiddleware = (
  ctx: ToolMiddlewareContext,
  next: (modifiedArgs?: unknown) => Promise<ToolOutput>,
) => Promise<ToolOutput>;

// ── Middleware pipeline ──

export type MiddlewareSet = {
  blockMiddlewares?: BlockMiddleware[];
  toolMiddlewares?: ToolMiddleware[];
};

// ── Errors ──

export class BlockedToolCall extends Error {
  constructor(
    readonly toolName: string,
    reason: string,
  ) {
    super(`Blocked tool "${toolName}": ${reason}`);
    this.name = "BlockedToolCall";
  }
}

export class BlockedCodeBlock extends Error {
  constructor(readonly reason: string) {
    super(`Blocked code block: ${reason}`);
    this.name = "BlockedCodeBlock";
  }
}

// ── Pipeline runners ──

export async function runBlockMiddlewares(
  block: CodeBlock,
  state: Record<string, unknown>,
  history: MiddlewareHistory,
  middlewares: BlockMiddleware[],
  execute: () => Promise<CodeExecutionResult>,
  stopRun?: () => void,
): Promise<{ result: CodeExecutionResult; warnings: string[] }> {
  if (middlewares.length === 0) {
    return { result: await execute(), warnings: [] };
  }

  const warnings: string[] = [];
  let blocked = false;
  let blockReason = "";

  const ctx: BlockMiddlewareContext = {
    block,
    history,
    state,
    warn: (msg) => warnings.push(msg),
    blockCode: (reason) => {
      blocked = true;
      blockReason = reason;
    },
    stop: stopRun ?? (() => {}),
  };

  // Build chain from right to left
  const chain: () => Promise<CodeExecutionResult> = middlewares.reduceRight<
    () => Promise<CodeExecutionResult>
  >(
    (next, middleware) => async () => middleware(ctx, next),
    execute,
  );

  if (blocked) {
    // A middleware blocked before calling next
    return {
      result: {
        code: block.code,
        stdout: "",
        error: `Blocked: ${blockReason}`,
        durationMs: 0,
      },
      warnings,
    };
  }

  const result = await chain();
  return { result, warnings };
}

export async function runToolMiddlewares(
  tool: AnyTool,
  jsName: string,
  args: unknown,
  history: MiddlewareHistory,
  middlewares: ToolMiddleware[],
  execute: () => Promise<ToolOutput>,
): Promise<ToolOutput> {
  if (middlewares.length === 0) {
    return execute();
  }

  let blocked = false;
  let blockReason = "";

  const ctx: ToolMiddlewareContext = {
    tool,
    jsName,
    args,
    history,
    warn: (_msg: string) => {
      // Warnings are collected at the block level via the observation;
      // tool middlewares can emit them but the caller must render them.
    },
    block: (reason) => {
      blocked = true;
      blockReason = reason;
    },
  };

  type Chain = (modifiedArgs?: unknown) => Promise<ToolOutput>;
  const chain: Chain = middlewares.reduceRight<Chain>(
    (next, middleware) => async (modifiedArgs?: unknown) =>
      middleware(ctx, () => next(modifiedArgs)),
    (_modifiedArgs?: unknown) => execute(),
  );

  if (blocked) {
    throw new BlockedToolCall(tool.name, blockReason);
  }

  return chain(args);
}