import { toToolResult, validateSchema } from "../core/tool";
import type { AnyTool, ToolOutput, ToolResult } from "../core/types";
import { closestName, normalizeKey, toJsName, uniqueJsName } from "./names";
import type { CodeActHooks } from "./types";
import { BlockedToolCall, runToolMiddlewares } from "./middleware";
import type { MiddlewareHistory, ToolMiddleware } from "./middleware";

export class ToolCallError extends Error {
  constructor(
    readonly tool: string,
    message: string,
  ) {
    super(message);
    this.name = "ToolCallError";
  }
}

/** Thrown by a stop-tool wrapper once its value is available. */
export class StopRun extends Error {
  constructor(readonly value?: unknown) {
    super("Tool requested stop");
    this.name = "StopRun";
  }
}

export type ToolRuntime = {
  cwd: string;
  stopped: boolean;
};

export type BoundTool = {
  tool: AnyTool;
  originalName: string;
  jsName: string;
  call: (...args: unknown[]) => unknown;
};

export type BindingSet = {
  tools: BoundTool[];
  direct: Record<string, unknown>;
  namespace: Record<string, (...args: unknown[]) => unknown>;
  runtime: ToolRuntime;
  /** Exposed for loop wiring. */
  _middlewareHistory?: MiddlewareHistory;
};

const SPECIAL_KEYS = new Set([
  "then",
  "catch",
  "finally",
  "toJSON",
  "inspect",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
  "constructor",
  "prototype",
  "__proto__",
]);

/**
 * Wrap tools as plain JS functions. Calls are validated, logged through hooks,
 * and return the tool's raw value (objects stay objects).
 */
export function bindTools(
  tools: AnyTool[],
  options: {
    cwd: string;
    hooks?: CodeActHooks;
    toolMiddlewares?: ToolMiddleware[];
    history?: MiddlewareHistory;
    /** Terminal tools; calling one stops the run synchronously. */
    stopTools?: AnyTool[];
  },
): BindingSet {
  const hooks = options.hooks ?? {};
  const runtime: ToolRuntime = {
    cwd: options.cwd,
    stopped: false,
  };
  const stopTools = new Set(options.stopTools ?? []);

  const used = new Set<string>();
  const bound: BoundTool[] = tools.map((tool) => {
    const jsName = uniqueJsName(tool.jsName ?? toJsName(tool.name), used);
    return {
      tool,
      originalName: tool.name,
      jsName,
      call: makeCall(tool, jsName, runtime, hooks, {
        toolMiddlewares: options.toolMiddlewares,
        history: options.history,
        isStopTool: stopTools.has(tool),
      }),
    };
  });

  const direct: Record<string, (...args: unknown[]) => unknown> = {};
  for (const item of bound) {
    direct[item.jsName] = item.call;
  }

  return {
    tools: bound,
    direct,
    namespace: makeNamespace(bound),
    runtime,
    _middlewareHistory: options.history,
  };
}

function makeCall(
  tool: AnyTool,
  jsName: string,
  runtime: ToolRuntime,
  hooks: CodeActHooks,
  opts: {
    toolMiddlewares?: ToolMiddleware[];
    history?: MiddlewareHistory;
    isStopTool?: boolean;
  },
): (...args: unknown[]) => Promise<unknown> {
  return (...args: unknown[]) => {
    const params = args.length === 0 ? {} : args[0];
    const started = performance.now();
    const event = { name: tool.name, jsName, args: params };

    if (opts.isStopTool) {
      runtime.stopped = true;
    }

    const pending = (async () => after(hooks.onToolCall?.(event), () => {
      const validation = validateSchema(tool.parameters, params);
      if (!validation.valid) {
        throw new ToolCallError(
          tool.name,
          `${tool.name}: ${validation.errors.join("; ")}`,
        );
      }

      // Wrap the actual execution with the tool middleware chain
      const execute = () => {
        let output: ToolOutput | Promise<ToolOutput>;
        try {
          output = tool.execute(params as never, {
            cwd: runtime.cwd,
            onUpdate: (result) => hooks.onToolUpdate?.({ ...event, result }),
          });
        } catch (error) {
          throw reportError(error, tool, event, started, hooks);
        }

        return after(
          output,
          (raw) => {
            const result = toToolResult(raw);
            opts.history?.record({
              type: "tool",
              name: tool.name,
              jsName,
              args: params,
              result,
              durationMs: performance.now() - started,
              timestamp: Date.now(),
            });
            return after(
              hooks.onToolResult?.({
                ...event,
                result,
                durationMs: performance.now() - started,
              }),
              () => {
                if (result.isError) {
                  throw new ToolCallError(tool.name, result.content);
                }
                const value = unwrapToolOutput(raw, result);
                if (opts.isStopTool) {
                  throw new StopRun(value);
                }
                return value;
              },
            );
          },
          (error) => {
            opts.history?.record({
              type: "tool",
              name: tool.name,
              jsName,
              args: params,
              error: error instanceof Error ? error.message : String(error),
              durationMs: performance.now() - started,
              timestamp: Date.now(),
            });
            throw reportError(error, tool, event, started, hooks);
          },
        );
      };

      if (opts.toolMiddlewares && opts.toolMiddlewares.length > 0) {
        return after(
          runToolMiddlewares(
            tool,
            jsName,
            params,
            opts.history!,
            opts.toolMiddlewares,
            execute as () => Promise<ToolOutput>,
          ),
          (output) => output,
          (error) => {
            if (error instanceof BlockedToolCall) {
              // Record the block as a history entry
              opts.history?.record({
                type: "tool",
                name: tool.name,
                jsName,
                args: params,
                error: error.message,
                durationMs: performance.now() - started,
                timestamp: Date.now(),
              });
            }
            throw reportError(error, tool, event, started, hooks);
          },
        );
      }

      return execute();
    }))();
    // Model code may call a tool without awaiting it. Such fire-and-forget
    // calls leave the rejection unobserved, which crashes the process as an
    // unhandled rejection. Absorb it here; callers that await still get the
    // rejection, and reportError already logs it via onToolError.
    void pending.catch(() => {});
    return pending;
  };
}

function makeNamespace(
  bound: BoundTool[],
): Record<string, (...args: unknown[]) => unknown> {
  const exact = new Map(bound.map((item) => [item.jsName, item]));
  const normalized = new Map<string, BoundTool>();
  for (const item of bound) {
    normalized.set(normalizeKey(item.originalName), item);
    normalized.set(normalizeKey(item.jsName), item);
  }

  return new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property !== "string") {
          return undefined;
        }
        if (SPECIAL_KEYS.has(property)) {
          return undefined;
        }

        const item =
          exact.get(property) ?? normalized.get(normalizeKey(property));
        if (item) {
          return item.call;
        }

        const suggestion = closestName(
          property,
          bound.flatMap((entry) => [entry.jsName, entry.originalName]),
        );
        const available = bound.map((entry) => entry.jsName).join(", ");
        throw new Error(
          `Unknown tool "${property}".${suggestion ? ` Did you mean "${suggestion}"?` : ""} Available: ${available}`,
        );
      },
      has(_target, property) {
        if (typeof property !== "string") {
          return false;
        }
        return exact.has(property) || normalized.has(normalizeKey(property));
      },
      ownKeys() {
        return bound.map((entry) => entry.jsName);
      },
      getOwnPropertyDescriptor() {
        return { enumerable: true, configurable: true };
      },
    },
  ) as Record<string, (...args: unknown[]) => unknown>;
}

function after<T, R>(
  value: T | Promise<T>,
  next: (value: T) => R,
  onError?: (error: unknown) => never,
): R | Promise<R> {
  if (isPromise(value)) {
    return value.then(next, (error) => {
      if (onError) {
        onError(error);
      }
      throw error;
    });
  }
  return next(value);
}

function isPromise<T = unknown>(value: unknown): value is Promise<T> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Promise<T>).then === "function"
  );
}

function reportError(
  error: unknown,
  tool: AnyTool,
  event: { name: string; jsName: string; args: unknown },
  started: number,
  hooks: CodeActHooks,
): ToolCallError {
  // StopRun must propagate through unmodified — the REPL catches it.
  if (error instanceof StopRun) {
    throw error;
  }
  const reported = error instanceof Error ? error : new Error(String(error));
  hooks.onToolError?.({
    ...event,
    error: reported,
    durationMs: performance.now() - started,
  });

  if (error instanceof ToolCallError) {
    return error;
  }
  return new ToolCallError(tool.name, `${tool.name}: ${reported.message}`);
}

function unwrapToolOutput(value: ToolOutput, result: ToolResult): unknown {
  if (isToolResult(value)) {
    return result.details ?? result.content;
  }
  return value;
}

function isToolResult(value: unknown): value is ToolResult {
  return (
    typeof value === "object" &&
    value !== null &&
    "content" in value &&
    typeof (value as ToolResult).content === "string"
  );
}