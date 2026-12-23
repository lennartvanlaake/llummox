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
      ctx.warn(
        "Use a reporting tool (e.g. 'Report subtask result') instead of `return` to deliver results. " +
          "`return` only surfaces the value in the observation — it does not stop the run or persist data.",
      );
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

  // Merge engine defaults with config-supplied middlewares (engine first)
  const toolMiddlewares = [
    toolRepetition,
    ...(middlewareSet?.toolMiddlewares ?? []),
  ];
  const blockMiddlewares = [
    warnReturn,
    blockRepetition,
    ...(middlewareSet?.blockMiddlewares ?? []),
  ];

  const bindings = bindTools(context.tools, {
    cwd: context.cwd,
    hooks,
    toolMiddlewares,
    history,
  });
  if (options.workspace) {
    bindings.direct.workspace = options.workspace;
  }
  const repl =
    options.repl?.(bindings, hooks) ??
    createRepl(bindings, hooks, { blockMiddlewares, history });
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