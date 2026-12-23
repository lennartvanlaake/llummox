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
      code = transpiler.transformSync(`(async () => {\n${block.code}\n})()`);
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
