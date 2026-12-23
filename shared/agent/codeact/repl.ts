import util from "node:util";
import vm from "node:vm";
import type { CodeBlock, CodeExecutionResult } from "../core/types";
import { StopRun } from "./bindings";
import type { BindingSet } from "./bindings";
import type { CodeActHooks, Repl } from "./types";

const transpiler = new Bun.Transpiler({ loader: "ts" });

/**
 * A persistent `node:vm` REPL. State survives across blocks; each block runs in
 * an async IIFE so `await` and top-level `return` both work.
 */
export function createRepl(bindings: BindingSet, hooks: CodeActHooks): Repl {
  const output: string[] = [];
  const state: Record<string, unknown> = {};
  const sandbox = {
    ...bindings.direct,
    state,
    tools: bindings.namespace,
    console: makeConsole(output, hooks),
    reportResult: (value: unknown) => {
      bindings.runtime.stop();
      return value;
    },
    JSON,
    Math,
    Date,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Promise,
    Error,
    Map,
    Set,
    RegExp,
  };
  const context = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const run = async (
    block: CodeBlock,
    timeoutMs: number,
  ): Promise<CodeExecutionResult> => {
    output.length = 0;
    const started = performance.now();

    let code: string;
    try {
      // Wrap before transpiling: Bun treats top-level `await` as ESM, which
      // rejects a top-level `return`. Inside the async IIFE both are valid.
      // Transform the last `return <expr>` into `return reportResult(<expr>)`
      // so that the model's intuitive use of `return` stops the run.
      const wrapped = `(async () => {\n${transformReturn(block.code)}\n})()`;
      code = transpiler.transformSync(wrapped);
    } catch (error) {
      return {
        code: block.code,
        stdout: drain(output),
        error: formatError(error),
        durationMs: performance.now() - started,
      };
    }

    try {
      const script = new vm.Script(code, { filename: "codeact.js" });
      const promise = script.runInContext(context, { timeout: timeoutMs });
      const value = await withDeadline(promise as Promise<unknown>, timeoutMs);
      return {
        code: block.code,
        value,
        stdout: drain(output),
        durationMs: performance.now() - started,
      };
    } catch (error) {
      if (error instanceof StopRun) {
        bindings.runtime.stopped = true;
        return {
          code: block.code,
          value: error.value,
          stdout: drain(output),
          durationMs: performance.now() - started,
        };
      }
      return {
        code: block.code,
        stdout: drain(output),
        error: formatError(error),
        durationMs: performance.now() - started,
      };
    }
  };

  return {
    get state() {
      return state;
    },
    get stopped() {
      return bindings.runtime.stopped;
    },
    run,
  };
}

type ConsoleLike = {
  log: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

function makeConsole(output: string[], hooks: CodeActHooks): ConsoleLike {
  const write =
    (level: "log" | "info" | "warn" | "error") =>
    (...args: unknown[]) => {
      output.push(`${level}: ${args.map(formatConsoleArg).join(" ")}`);
      hooks.onConsole?.({ level, args });
    };

  return {
    log: write("log"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  };
}

function formatConsoleArg(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  return util.inspect(value, {
    depth: 4,
    maxArrayLength: 50,
    maxStringLength: 2000,
  });
}

function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Code block timed out after ${timeoutMs}ms`)),
      timeoutMs,
    );
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

function drain(output: string[]): string {
  const text = output.join("\n");
  output.length = 0;
  return text;
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

/**
 * Transform the last `return <expr>` in a code block into
 * `return reportResult(<expr>)`, which stops the run and returns the value.
 * Handles multi-line expressions (e.g. returning a large object literal).
 * Lines where `return` appears inside a comment are ignored.
 */
function transformReturn(code: string): string {
  const lines = code.split("\n");
  let inBlockComment = false;

  for (let i = lines.length - 1; i >= 0; i--) {
    const raw = lines[i]!;

    // Track block comments from bottom up
    if (raw.includes("*/")) inBlockComment = false;
    if (raw.includes("/*")) {
      inBlockComment = true;
      continue;
    }
    if (inBlockComment) continue;

    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("//") || trimmed.startsWith("*")) {
      continue;
    }

    // Check if this line starts a `return` statement
    if (!/^return\b/.test(trimmed)) continue;
    // Skip if return is inside a string on this line (heuristic)
    if (trimmed.includes('"return') || trimmed.includes("'return")) continue;

    // Collect the full return expression across multiple lines.
    // Start from the return line, find its indentation, and absorb
    // subsequent lines that are indented deeper (continuation lines).
    const returnIndent = raw.match(/^\s*/)?.[0] ?? "";
    const restLines: string[] = [raw];
    let j = i + 1;
    while (j < lines.length) {
      const next = lines[j]!;
      const nextIndent = next.match(/^\s*/)?.[0] ?? "";
      // A line at the same or lesser indent ends the return expression
      if (nextIndent.length <= returnIndent.length && next.trim() !== "") {
        // ...unless it's a closing brace/bracket/paren that belongs to us
        if (/^[}\])]\s*;?\s*$/.test(next.trim()) && restLines.length > 1) {
          restLines.push(next);
          j++;
          continue;
        }
        break;
      }
      restLines.push(next);
      j++;
    }

    // Reconstruct the expression, strip trailing semicolon
    const returnLine = restLines[0]!;
    const expr = restLines
      .map((line, idx) => {
        if (idx === 0) return line.replace(/^\s*return\b\s*/, "").replace(/;\s*$/, "");
        return line;
      })
      .join("\n")
      .trim();

    const finalExpr = expr || "undefined";

    // Replace the first line with the wrapped return, remove subsequent lines
    lines[i] = `${returnIndent}return reportResult(${finalExpr});`;
    const removed = restLines.length - 1;
    if (removed > 0) {
      lines.splice(i + 1, removed);
    }

    break;
  }

  return lines.join("\n");
}
