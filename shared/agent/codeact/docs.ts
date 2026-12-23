import { toJsonSchema } from "../core/tool";
import type { TSchema } from "../core/tool";
import type { BoundTool } from "./bindings";

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, unknown>;
  required?: string[];
  enum?: unknown[];
  anyOf?: unknown[];
  oneOf?: unknown[];
  items?: unknown;
};

/** Render the tool docs injected into the code-act system prompt. */
export function renderToolDocs(tools: BoundTool[]): string {
  const lines = [
    "## REPL",
    "",
    "Each ```js block runs in a persistent async REPL.",
    "Code is wrapped in `(async () => { ... })()` — the last expression's value is the return value.",
    "",
    "- Await every tool call: `const value = await read({ path: \"a.ts\" })`.",
    "- Use `state.key = value` for values that persist across blocks.",
    "- Use `return value` or let the last expression be the value to send it back as the observation.",
    "- `import`, `require()`, `process`, and `fetch` are not available.",
    `- Available tools: ${tools.map((tool) => `\`${tool.jsName}\``).join(", ") || "(none)"}. Only these names are callable.`,
    "",
    "## Functions",
    "",
  ];

  for (const tool of tools) {
    lines.push(renderToolDoc(tool));
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function renderToolDoc(bound: BoundTool): string {
  const tool = bound.tool;
  const returns = tool.returns
    ? renderType(toJsonSchema(tool.returns))
    : "unknown";
  const signature = `${bound.jsName}(${renderParams(tool.parameters)}): Promise<${returns}>`;
  const alias =
    bound.jsName === tool.name
      ? ""
      : `\n// tool name: ${JSON.stringify(tool.name)}`;
  const example = tool.examples?.[0] ? `\nExample: ${tool.examples[0]}` : "";
  return `### ${signature}\n${tool.description}${alias}${example}`;
}

function renderParams(schema: TSchema | object): string {
  const json = toJsonSchema(schema) as JsonSchema;
  const properties = json.properties;
  if (!properties || typeof properties !== "object") {
    return "args";
  }

  const entries = Object.entries(properties);
  if (entries.length === 0) {
    return "";
  }

  const required = new Set(Array.isArray(json.required) ? json.required : []);
  const params = entries.map(
    ([key, value]) =>
      `${key}${required.has(key) ? "" : "?"}: ${renderType(value)}`,
  );
  return `{ ${params.join("; ")} }`;
}

function renderType(schema: unknown): string {
  if (!schema || typeof schema !== "object") {
    return "unknown";
  }

  const json = schema as JsonSchema;
  if (Array.isArray(json.enum)) {
    return json.enum.map((value) => JSON.stringify(value)).join(" | ");
  }
  if (Array.isArray(json.anyOf)) {
    return json.anyOf.map(renderType).join(" | ");
  }
  if (Array.isArray(json.oneOf)) {
    return json.oneOf.map(renderType).join(" | ");
  }
  if (Array.isArray(json.type)) {
    return json.type.map((type) => renderType({ type })).join(" | ");
  }

  switch (json.type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return `${renderType(json.items)}[]`;
    case "object": {
      const params = json.properties ? renderParams(json) : "";
      return params || "{}";
    }
    default: {
      const params = json.properties ? renderParams(json) : "";
      return params || "unknown";
    }
  }
}
