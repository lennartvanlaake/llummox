import { ReActAgent } from "../core/agent";
import type { Agent } from "../core/types";
import { collectTools } from "./collect";
import { codeActLoop } from "./loop";
import type { CodeActAgentConfig } from "./types";

/**
 * Session facade for the code-act loop. Factories are resolved once, lazily, so
 * construction stays synchronous.
 */
export function createCodeActAgent(config: CodeActAgentConfig): Agent {
  const { tools: sources, timeoutMs, hooks, repl, workspace, globals, declarations, reportResult, reportFailure, ...rest } = config;
  const resolved = collectTools(...sources);

  return new ReActAgent({
    ...rest,
    tools: [],
    loop: async (context) => {
      const tools = await resolved;
      return codeActLoop(
        { ...context, tools },
        { timeoutMs, hooks, repl, workspace, globals, declarations, reportResult, reportFailure },
      );
    },
  });
}
