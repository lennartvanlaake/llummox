import type { Static, TSchema } from "@sinclair/typebox";

export type ToolCall = {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
};

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; content: string; tool_call_id: string };

export type OpenAiTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ResponseFormat =
  | { type: "json_object" }
  | {
      type: "json_schema";
      json_schema: {
        name: string;
        strict?: boolean;
        schema: Record<string, unknown>;
      };
    };

export type ToolChoice =
  | "auto"
  | "none"
  | "required"
  | { type: "function"; function: { name: string } };

export type TraceCtx = {
  sessionId: string;
  phase: string;
  taskId?: string;
  subtaskId?: string;
  projectId?: string;
};

export type ChatOptions = {
  tools?: OpenAiTool[];
  toolChoice?: ToolChoice;
  responseFormat?: ResponseFormat;
  temperature?: number;
  maxTokens?: number;
  extra?: Record<string, unknown>;
};

export type ChatChoice = {
  index: number;
  finish_reason?: string;
  message: {
    role: "assistant";
    content?: string | null;
    tool_calls?: ToolCall[];
    reasoning_content?: string;
  };
};

export type ChatCompletionResponse = {
  id?: string;
  model?: string;
  choices: ChatChoice[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
};

export interface ChatClient {
  chat(
    messages: ChatMessage[],
    options?: ChatOptions,
  ): Promise<ChatCompletionResponse>;
  setTrace?(ctx: TraceCtx): void;
}

export type ToolResult = {
  content: string;
  details?: unknown;
  isError?: boolean;
};

export type ToolOutput =
  | string
  | number
  | boolean
  | object
  | null
  | void
  | ToolResult;

export type ToolContext = {
  cwd: string;
  onUpdate?: (result: ToolResult) => void;
};

export type Tool<Params extends TSchema = TSchema> = {
  name: string;
  /** Optional JS identifier used by the code-act REPL. Defaults to a camelCase form of name. */
  jsName?: string;
  description: string;
  parameters: Params;
  /** Documentation-only return schema for code-act prompts. */
  returns?: TSchema;
  /** Optional copy-paste examples for code-act prompts. */
  examples?: string[];
  execute: (
    args: Static<Params>,
    context: ToolContext,
  ) => ToolOutput | Promise<ToolOutput>;
};

export type AnyTool = Tool<any>;

/**
 * A terminal tool supplied by the caller. Calling it ends the agent run.
 * Both loops detect these by identity, not by name.
 */
export type ReportTool = AnyTool;

export type CodeBlock = {
  language: "js" | "ts";
  code: string;
};

export type CodeExecutionResult = {
  code: string;
  value?: unknown;
  stdout: string;
  error?: string;
  warnings?: string[];
  durationMs: number;
};

export type StepInfo = {
  step: number;
  messages: ChatMessage[];
  response: ChatCompletionResponse;
  toolCalls?: ToolCall[];
  codeBlocks?: CodeBlock[];
  results?: CodeExecutionResult[];
};

export type OnStep = (info: StepInfo) => void | Promise<void>;

export type AgentRunResult = {
  text: string;
  messages: ChatMessage[];
  steps: number;
  finishReason?: string;
};

export type PromptOptions = {
  maxSteps?: number;
  onStep?: OnStep;
};

export interface Agent {
  readonly messages: readonly ChatMessage[];
  prompt(input: string, options?: PromptOptions): Promise<AgentRunResult>;
  getLastAssistantText(): string | undefined;
  dispose(): void;
}


