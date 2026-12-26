import type { ReActAgentConfig } from "../core/agent";
import type {
  CodeBlock,
  CodeExecutionResult,
  ToolResult,
} from "../core/types";
import type { ReportTool } from "../core/types";
import type { BindingSet } from "./bindings";
import type { ToolSource } from "./collect";

export type ToolCallEvent = {
  name: string;
  jsName: string;
  args: unknown;
};

export type ToolResultEvent = ToolCallEvent & {
  result: ToolResult;
  durationMs: number;
};

export type ToolErrorEvent = ToolCallEvent & {
  error: Error;
  durationMs: number;
};

export type ConsoleEvent = {
  level: "log" | "info" | "warn" | "error";
  args: unknown[];
};

import type { MiddlewareSet } from "./middleware";

export type CodeActHooks = {
  onToolCall?: (event: ToolCallEvent) => void | Promise<void>;
  onToolResult?: (event: ToolResultEvent) => void | Promise<void>;
  onToolError?: (event: ToolErrorEvent) => void;
  onToolUpdate?: (event: ToolCallEvent & { result: ToolResult }) => void;
  onConsole?: (event: ConsoleEvent) => void;
  onCodeStart?: (block: CodeBlock) => void | Promise<void>;
  onCodeEnd?: (result: CodeExecutionResult) => void | Promise<void>;
  /** Middleware pipeline for intercepting blocks and tool calls. */
  middleware?: MiddlewareSet;
};

export type Repl = {
  run(
    block: CodeBlock,
    timeoutMs: number,
  ): Promise<CodeExecutionResult & { warnings?: string[] }>;
  readonly state: Record<string, unknown>;
  readonly stopped: boolean;
};

export type ReplFactory = (bindings: BindingSet, hooks: CodeActHooks) => Repl;

export type CodeActAgentConfig = Omit<ReActAgentConfig, "loop" | "tools"> & {
  tools: ToolSource[];
  timeoutMs?: number;
  hooks?: CodeActHooks;
  repl?: ReplFactory;
  /** Object injected as the `workspace` global in the REPL sandbox. */
  workspace?: object;
  /** Additional named globals injected into the REPL sandbox. */
  globals?: Record<string, unknown>;
  /** TS declarations injected into the generated tool docs. */
  declarations?: string[];
  /** Terminal tool for successful results; also used for bare `return` values. */
  reportResult?: ReportTool;
  /** Terminal tool for failures; also used when a block throws. */
  reportFailure?: ReportTool;
};

export type CodeActLoopOptions = {
  hooks?: CodeActHooks;
  timeoutMs?: number;
  repl?: ReplFactory;
  /** Object injected as the `workspace` global in the REPL sandbox. */
  workspace?: object;
  /** Additional named globals injected into the REPL sandbox. */
  globals?: Record<string, unknown>;
  /** TS declarations injected into the generated tool docs. */
  declarations?: string[];
  /** Terminal tool for successful results; also used for bare `return` values. */
  reportResult?: ReportTool;
  /** Terminal tool for failures; also used when a block throws. */
  reportFailure?: ReportTool;
};
