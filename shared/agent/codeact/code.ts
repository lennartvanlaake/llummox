import util from "node:util";
import type {
  ChatMessage,
  CodeBlock,
  CodeExecutionResult,
} from "../core/types";

const FENCE = /```\s*(js|javascript|ts|typescript)\s*\n([\s\S]*?)```/gi;
const OPEN_FENCE = /```\s*(js|javascript|ts|typescript)\s*\n([\s\S]*)$/i;
const MAX_OBSERVATION_CHARS = 4000;

export function extractCodeBlocks(text: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  FENCE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = FENCE.exec(text))) {
    const code = match[2]!.trim();
    if (code) {
      blocks.push({
        language: match[1]!.toLowerCase().startsWith("ts") ? "ts" : "js",
        code,
      });
    }
  }

  if (blocks.length === 0) {
    const open = OPEN_FENCE.exec(text);
    const code = open?.[2]?.trim();
    if (code) {
      blocks.push({
        language: open![1]!.toLowerCase().startsWith("ts") ? "ts" : "js",
        code,
      });
    }
  }

  return blocks;
}

/** Add tool docs to the system message without mutating the caller's history. */
export function injectToolDocs(
  messages: ChatMessage[],
  docs: string,
): ChatMessage[] {
  const copy = messages.map((message) => ({ ...message }));
  const system = copy.find((message) => message.role === "system");

  if (system && system.role === "system") {
    system.content = `${system.content}\n\n${docs}`;
    return copy;
  }

  copy.unshift({ role: "system", content: docs });
  return copy;
}

export function renderObservation(results: CodeExecutionResult[]): string {
  const body = results
    .map((result, index) => {
      const lines = [`<block index="${index + 1}">`];
      if (result.error) {
        lines.push(`error: ${result.error}`);
      } else {
        lines.push(`return: ${formatValue(result.value)}`);
      }
      if (result.warnings?.length) {
        for (const w of result.warnings) {
          lines.push(`warn: ${w}`);
        }
      }
      if (result.stdout.trim()) {
        lines.push(`stdout:\n${result.stdout.trim()}`);
      }
      lines.push("</block>");
      return lines.join("\n");
    })
    .join("\n");

  return `<observation>\n${truncate(body, MAX_OBSERVATION_CHARS)}\n</observation>`;
}

export function formatValue(value: unknown): string {
  if (value === undefined) {
    return "undefined";
  }
  if (typeof value === "string") {
    return value;
  }
  return util.inspect(value, {
    depth: 4,
    maxArrayLength: 50,
    maxStringLength: 2000,
    breakLength: 100,
  });
}

function truncate(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const head = Math.floor(max * 0.7);
  const tail = max - head;
  return `${text.slice(0, head)}\n… [truncated ${text.length - max} chars] …\n${text.slice(-tail)}`;
}
