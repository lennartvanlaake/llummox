import util from "node:util";
import vm from "node:vm";
import { Lang, parse } from "@ast-grep/napi";
import type { CodeBlock, CodeExecutionResult } from "../core/types";
import { StopRun } from "./bindings";
import type { BindingSet } from "./bindings";
import type { CodeActHooks, Repl } from "./types";
import { runBlockMiddlewares } from "./middleware";
import type { BlockMiddleware, MiddlewareHistory } from "./middleware";

const transpiler = new Bun.Transpiler({ loader: "ts" });

/**
 * A persistent `node:vm` REPL. State survives across blocks; each block runs in
 * an async IIFE so `await` and top-level `return` both work.
 */
export function createRepl(
  bindings: BindingSet,
  hooks: CodeActHooks,
  opts?: {
    blockMiddlewares?: BlockMiddleware[];
    history?: MiddlewareHistory;
    /** Called when a block middleware calls ctx.stop(). */
    stopRun?: () => void;
  },
): Repl {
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

    const execute = async (): Promise<CodeExecutionResult> => {
      let code: string;
      try {
        code = transpiler.transformSync(
          `(async () => {\n${autoReturnLastExpression(awaitDetachedAsyncIifes(block.code))}\n})()`,
        );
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
        const value = await withDeadline(
          promise as Promise<unknown>,
          timeoutMs,
        );

        const result: CodeExecutionResult = {
          code: block.code,
          value,
          stdout: drain(output),
          durationMs: performance.now() - started,
        };

        opts?.history?.record({
          type: "block",
          code: block.code,
          result,
          timestamp: Date.now(),
        });

        return result;
      } catch (error) {
        if (error instanceof StopRun) {
          bindings.runtime.stopped = true;
          const result = {
            code: block.code,
            value: error.value,
            stdout: drain(output),
            durationMs: performance.now() - started,
          };
          opts?.history?.record({
            type: "block",
            code: block.code,
            result,
            timestamp: Date.now(),
          });
          return result;
        }
        const result = {
          code: block.code,
          stdout: drain(output),
          error: formatError(error),
          durationMs: performance.now() - started,
        };
        opts?.history?.record({
          type: "block",
          code: block.code,
          result,
          timestamp: Date.now(),
        });
        return result;
      }
    };

    if (opts?.blockMiddlewares && opts.blockMiddlewares.length > 0) {
      const { result, warnings } = await runBlockMiddlewares(
        block,
        state,
        opts.history ?? bindings._middlewareHistory!,
        opts.blockMiddlewares,
        execute,
        opts.stopRun,
      );
      if (warnings.length > 0) {
        result.warnings = [...(result.warnings ?? []), ...warnings];
      }
      return result;
    }

    return execute();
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
 * A model-written `(async () => { ... })();` statement leaves its promise
 * unobserved, so a rejection becomes an unhandled rejection that can kill the
 * process. Await such IIFEs so errors stay inside the block.
 */
function awaitDetachedAsyncIifes(code: string): string {
  return code.replace(
    /(^|[\n;{]\s*)(\(\s*async\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>)/gm,
    (_match, prefix: string, iife: string) => `${prefix}await ${iife}`,
  );
}

/**
 * Turn a trailing expression statement into an explicit `return` so the
 * observation contains its value. Statements such as `const x = 1` and blocks
 * with an existing `return` are left untouched.
 */
function autoReturnLastExpression(code: string): string {
  let root;
  try {
    root = parse(Lang.JavaScript, code).root();
  } catch {
    return code;
  }

  const statements = root.children().filter((node) => {
    const kind = node.kind();
    return kind !== "comment" && kind !== "empty_statement";
  });
  const last = statements.at(-1);
  if (!last || last.kind() !== "expression_statement") return code;

  const expression = last.children().find(
    (child) => child.kind() !== ";",
  );
  if (!expression) return code;

  const range = expression.range();
  const start = range.start.index;
  const end = range.end.index;
  const suffix = code.slice(end);
  const needsSemicolon = !/^\s*;/.test(suffix);
  return (
    code.slice(0, start) +
    "return " +
    code.slice(start, end) +
    (needsSemicolon ? ";" : "") +
    suffix
  );
}