import { MaxStepsError } from "../core/loop";
import type { LoopContext } from "../core/loop";
import { logMessage, logToolCall, logger } from "../core/logging";
import type {
  AgentRunResult,
  ChatMessage,
  CodeExecutionResult,
} from "../core/types";
import { bindTools } from "./bindings";
import { extractCodeBlocks, injectToolDocs, renderObservation } from "./code";
import { renderToolDocs } from "./docs";
import { createRepl } from "./repl";
import type { CodeActHooks, CodeActLoopOptions } from "./types";
import { createMiddlewareHistory } from "./middleware";
import type {
  BlockMiddleware,
  MiddlewareHistory,
  ToolMiddleware,
} from "./middleware";
import type { CodeBlock } from "../core/types";

const DEFAULT_TIMEOUT_MS = 10_000;

const defaultHooks: CodeActHooks = {
  onToolCall: ({ name, args }) => logToolCall(name, args),
  onToolResult: ({ name, result, durationMs }) => {
    if (result.isError) {
      logger.error(`Tool ${name} failed: ${result.content}`);
    } else {
      logger.warn(
        `Tool ${name} -> ${result.content} (${Math.round(durationMs)}ms)`,
      );
    }
  },
  onToolUpdate: ({ name, result }) =>
    logger.debug(`Tool ${name} update: ${result.content}`),
  onCodeEnd: (result) => {
    if (result.warnings?.length) {
      for (const w of result.warnings) {
        logger.warn(`[middleware] ${w}`);
      }
    }
  },
  onConsole: ({ level, args }) => {
    const message = args
      .map((arg) => (typeof arg === "string" ? arg : String(arg)))
      .join(" ");
    if (level === "error") {
      logger.error(message);
    } else if (level === "warn") {
      logger.warn(message);
    } else {
      logger.info(message);
    }
  },
};

/**
 * Code-act loop: the model writes JS blocks; each block runs in a persistent
 * REPL where tools are plain async functions.
 */
export async function codeActLoop(
  context: LoopContext,
  options: CodeActLoopOptions = {},
): Promise<AgentRunResult> {
  const hooks = options.hooks ?? defaultHooks;
  const middlewareSet = hooks.middleware;

  // Set up shared middleware history
  const history: MiddlewareHistory = createMiddlewareHistory();

  // Engine-default block middleware: warn if the block uses `return <expr>` to
  // deliver a result instead of a dedicated reporting tool.
  const warnReturn: BlockMiddleware = async (ctx, next) => {
    const hasTopLevelReturn = /^\s*return\s+.+/m.test(ctx.block.code);
    if (hasTopLevelReturn) {
      if (options.reportResult) {
        const name = options.reportResult.jsName ?? options.reportResult.name;
        ctx.warn(
          `The return value will be auto-reported via ${name}(). ` +
            `In the future, call ${name}(value) explicitly to report and stop.`,
        );
      } else {
        ctx.warn(
          "Use a reporting tool instead of `return` to deliver results. " +
            "`return` only surfaces the value in the observation — it does not stop the run or persist data.",
        );
      }
    }
    return next();
  };

  // Engine-default block middleware: block if the code is identical to the
  // previous block (100% repetition / loop).
  const blockRepetition: BlockMiddleware = async (ctx, next) => {
    const lastBlock = ctx.history.entries
      .filter((e): e is { type: "block"; code: string; timestamp: number } =>
        e.type === "block",
      )
      .at(-1);
    if (lastBlock && lastBlock.code === ctx.block.code) {
      ctx.warn("This block is identical to the previous one — blocking to avoid a loop.");
      ctx.block("Identical block repeated — likely a loop");
      return {
        code: ctx.block.code,
        stdout: "",
        error: "Blocked: identical to previous block — likely a loop",
        durationMs: 0,
      };
    }
    return next();
  };

  // Engine-default tool middleware: warn if the same tool has been called
  // 3+ times consecutively.
  const toolRepetition: ToolMiddleware = async (ctx, next) => {
    const consecutive = ctx.history.consecutiveToolCalls(ctx.tool.name);
    if (consecutive >= 3) {
      ctx.warn(
        `You've called ${ctx.tool.name} ${consecutive + 1} times in a row. ` +
          "Consider a different approach.",
      );
    }
    return next();
  };

  // Engine-default block middleware: if the block returns a concrete value
  // and made no tool calls, treat it as a reportResult — stop the run.
  const autoReport: BlockMiddleware = async (ctx, next) => {
    const toolEntriesBefore = ctx.history.entries.filter(
      (e) => e.type === "tool",
    ).length;
    const result = await next();
    const toolEntriesAfter = ctx.history.entries.filter(
      (e) => e.type === "tool",
    ).length;

    if (
      !result.error &&
      result.value !== undefined &&
      toolEntriesAfter === toolEntriesBefore
    ) {
      const name = options.reportResult?.jsName ?? options.reportResult?.name;
      if (options.reportResult && name) {
        await options.reportResult.execute(result.value, {
          cwd: context.cwd,
        });
        ctx.warn(
          `No tools were called and a value was returned. ` +
            `Auto-reported via ${name}(). The run will stop.`,
        );
      } else {
        ctx.warn(
          "No tools were called and a value was returned. " +
            "This is treated as the final result — the run will stop. " +
            "In the future, use a reporting tool (e.g. 'Report subtask result') instead.",
        );
      }
      ctx.stop();
    }
    return result;
  };

  // Merge engine defaults with config-supplied middlewares (engine first)
  const toolMiddlewares = [
    toolRepetition,
    ...(middlewareSet?.toolMiddlewares ?? []),
  ];
  const blockMiddlewares = [
    warnReturn,
    blockRepetition,
    autoReport,
    ...(middlewareSet?.blockMiddlewares ?? []),
  ];

  // Report tools are terminal: calling one stops the run. Bind them so the
  // model can call them and they appear in the tool docs.
  const stopTools = [options.reportResult, options.reportFailure].filter(
    (t): t is NonNullable<typeof t> => t !== undefined,
  );
  const allTools = [...context.tools];
  for (const tool of stopTools) {
    if (!allTools.includes(tool)) {
      allTools.push(tool);
    }
  }
  const bindings = bindTools(allTools, {
    cwd: context.cwd,
    hooks,
    toolMiddlewares,
    history,
    stopTools,
  });
  if (options.workspace) {
    bindings.direct.workspace = options.workspace;
  }
  const blockStop = () => {
    bindings.runtime.stopped = true;
  };
  const repl =
    options.repl?.(bindings, hooks) ??
    createRepl(bindings, hooks, { blockMiddlewares, history, stopRun: blockStop });
  const docs = renderToolDocs(bindings.tools);
  const messages = context.messages;

  for (let step = 0; step < context.maxSteps; step++) {
    const response = await context.client.chat(
      injectToolDocs(messages, docs),
      {
        temperature: context.temperature,
        maxTokens: context.maxTokens,
      },
    );

    const choice = response.choices[0];
    if (!choice) {
      throw new Error("llama.cpp returned no choices");
    }

    const text = choice.message.content ?? "";
    const assistant: ChatMessage = { role: "assistant", content: text };
    messages.push(assistant);
    logMessage(assistant);

    const codeBlocks = extractCodeBlocks(text);
    const results: CodeExecutionResult[] = [];

    if (codeBlocks.length > 0) {
      for (const block of codeBlocks) {
        await hooks.onCodeStart?.(block);
        const result = await repl.run(
          block,
          options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        );
        if (result.error && options.reportFailure) {
          await options.reportFailure.execute(result.error, {
            cwd: context.cwd,
          });
          bindings.runtime.stopped = true;
        }
        results.push(result);
        await hooks.onCodeEnd?.(result);
        if (result.error || repl.stopped || bindings.runtime.stopped) {
          break;
        }
      }

      messages.push({ role: "user", content: renderObservation(results) });

      if (repl.stopped || bindings.runtime.stopped) {
        return {
          text,
          messages,
          steps: step + 1,
          finishReason: "stop",
        };
      }
    }

    await context.onStep?.({
      step,
      messages,
      response,
      codeBlocks,
      results,
    });
  }

  throw new MaxStepsError(context.maxSteps, messages);
}