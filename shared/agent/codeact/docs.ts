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
  description?: string;
};

export type ToolDocsOptions = {
  /** TS declarations (e.g. `declare const data: {...}`) injected into the docs. */
  declarations?: string[];
};

/** Render the tool docs injected into the code-act system prompt. */
export function renderToolDocs(
  tools: BoundTool[],
  options: ToolDocsOptions = {},
): string {
  const lines = [
    "## REPL",
    "",
    "Each ```js block runs in a persistent REPL. Write calls as single-line",
    "expressions — the value of the last expression is returned automatically:",
    "",
    "```js",
    'exampleTool("exampleArg")',
    "```",
    "",
    "Tool calls are async internally but you do not need to await a call when it",
    "is the last expression in the block. For multi-step code you can still use",
    "`await` and `const`, e.g. `const w = await exampleTool(\"exampleArg\"); w.value`.",
    "Use `state.key = value` for values that persist across blocks, and `return`",
    "or the last expression to send a value back as the observation.",
    "`import`, `require()`, `process`, and `fetch` are not available.",
    `- Available tools: ${tools.map((tool) => `\`${tool.jsName}\``).join(", ") || "(none)"}. Only these names are callable.`,
    "",
    "ONLY the globals declared below and the tools listed above are available.",
    "This is a plain JavaScript sandbox: neither Node.js nor browser/Window APIs",
    "are available. No fs, process, require, Buffer, URL, fetch, timers, or DOM.",
    "Do not assume any built-ins beyond plain JavaScript primitives.",
    "",
  ];

  const declarations = options.declarations ?? [];
  if (declarations.length) {
    lines.push("## Declarations", "", "```ts", ...declarations, "```", "");

    const dataKey = firstDeclaredKey(declarations);
    lines.push(
      "## Data access",
      "",
      "Read declared globals directly in JavaScript, e.g.",
      "```js",
      dataKey ? `data.${dataKey}` : "data.<key>",
      "```",
      "",
      "Workspace data is read-only and addressed by path, e.g.",
      "```js",
      "workspace.<path>",
      "```",
      "Use it only to inspect data already loaded into the task, or to copy a data path into a subtask input. It can not read files or access the filesystem.",
      "",
    );
  }

  lines.push("## Functions", "");

  for (const tool of tools) {
    lines.push(renderToolDoc(tool));
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

function firstDeclaredKey(declarations: string[]): string | undefined {
  for (const declaration of declarations) {
    const match = declaration.match(
      /declare\s+const\s+data\s*:\s*\{([^}]*)\}/,
    );
    if (!match) continue;
    const key = match[1]!.trim().match(/^([A-Za-z_$][\w$]*)/);
    if (key) return key[1];
  }
  return undefined;
}

function renderToolDoc(bound: BoundTool): string {
  const tool = bound.tool;
  const returns = tool.returns ? renderType(toJsonSchema(tool.returns)) : "any";
  const signature = `declare function ${bound.jsName}(${renderParams(tool.parameters)}): ${returns};`;

  const jsdoc: string[] = ["/**"];
  if (tool.description) {
    for (const line of tool.description.split("\n")) {
      jsdoc.push(` * ${line}`);
    }
  }
  const params = paramDescriptions(tool.parameters);
  for (const [name, description] of params) {
    jsdoc.push(` * @param ${name} - ${description}`);
  }
  if (tool.examples?.[0]) {
    jsdoc.push(` * Example: ${tool.examples[0]}`);
  }
  if (jsdoc.length === 1) {
    jsdoc.push(" * Tool with no additional documentation.");
  }
  jsdoc.push(" */");

  return `${jsdoc.join("\n")}\n${signature}`;
}

function paramDescriptions(schema: TSchema | object): [string, string][] {
  const json = toJsonSchema(schema) as JsonSchema;
  const properties = json.properties;
  if (!properties || typeof properties !== "object") return [];
  const result: [string, string][] = [];
  for (const [key, value] of Object.entries(properties)) {
    const description = (value as JsonSchema).description;
    if (description) result.push([key, description]);
  }
  return result;
}

function renderParams(schema: TSchema | object): string {
  const json = toJsonSchema(schema) as JsonSchema;
  if (json.type === "null") return "";
  const properties = json.properties;
  if (!properties || typeof properties !== "object") {
    return "args: any";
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
    return "any";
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
      return params || "any";
    }
  }
}
