export type TracePhase =
  | "plan"
  | "validate"
  | "execute"
  | "merge"
  | "check";

export type TraceCtx = {
  sessionId: string;
  phase: TracePhase;
  taskId?: string;
  subtaskId?: string;
  projectId?: string;
};

export type LlmCallRecord = {
  sessionId: string;
  phase: TracePhase;
  taskId?: string;
  subtaskId?: string;
  projectId?: string;
  model: string;
  messages: string;
  response: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  durationMs: number;
};