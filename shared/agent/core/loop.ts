import type {
  AgentRunResult,
  AnyTool,
  ChatClient,
  ChatMessage,
  OnStep,
  ReportTool,
} from "./types";

export type LoopContext = {
  client: ChatClient;
  messages: ChatMessage[];
  tools: AnyTool[];
  maxSteps: number;
  cwd: string;
  temperature?: number;
  maxTokens?: number;
  onStep?: OnStep;
  /** Terminal tools; calling one ends the loop. */
  reportResult?: ReportTool;
  reportFailure?: ReportTool;
};

export type AgentLoop = (context: LoopContext) => Promise<AgentRunResult>;

export class MaxStepsError extends Error {
  constructor(
    readonly steps: number,
    readonly messages: ChatMessage[],
  ) {
    super(`Agent exceeded maxSteps (${steps})`);
    this.name = "MaxStepsError";
  }
}
