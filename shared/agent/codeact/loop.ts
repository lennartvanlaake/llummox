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

const DEFAULT_TIMEOUT_MS = 10_000;

const defaultHooks: CodeActHooks = {
  onToolCall: ({ name, args }) => logToolCall(name, args),
  onToolResult: ({ name, result, durationMs }) => {
    if (result.isError) {
      logger.error(`Tool ${name} failed: ${result.content}`);
    } else {
      logger.debug(
        `Tool ${name} -> ${result.content} (${Math.round(durationMs)}ms)`,
      );
    }
  },
  onToolUpdate: ({ name, result }) =>
    logger.debug(`Tool ${name} update: ${result.content}`),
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
  const bindings = bindTools(context.tools, { cwd: context.cwd, hooks });
  if (options.workspace) {
    bindings.direct.workspace = options.workspace;
  }
  const repl = options.repl?.(bindings, hooks) ?? createRepl(bindings, hooks);
  const docs = renderToolDocs(bindings.tools);
  const history = context.messages;

  for (let step = 0; step < context.maxSteps; step++) {
    const response = await context.client.chat(injectToolDocs(history, docs), {
      temperature: context.temperature,
      maxTokens: context.maxTokens,
    });

    const choice = response.choices[0];
    if (!choice) {
      throw new Error("llama.cpp returned no choices");
    }

    const text = choice.message.content ?? "";
    const assistant: ChatMessage = { role: "assistant", content: text };
    history.push(assistant);
    logMessage(assistant);

    const codeBlocks = extractCodeBlocks(text);
    const results: CodeExecutionResult[] = [];

    if (codeBlocks.length === 0) {
      await context.onStep?.({ step, messages: history, response, codeBlocks, results });
      return {
        text,
        messages: history,
        steps: step + 1,
        finishReason: choice.finish_reason,
      };
    }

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

    await context.onStep?.({ step, messages: history, response, codeBlocks, results });
    history.push({ role: "user", content: renderObservation(results) });

    if (repl.stopped || bindings.runtime.stopped) {
      return {
        text,
        messages: history,
        steps: step + 1,
        finishReason: "stop",
      };
    }
  }

  throw new MaxStepsError(context.maxSteps, history);
}
