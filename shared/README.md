# shared/agent

Small pi-free agent runtime for a local llama.cpp server using its OpenAI-compatible API.

## Layout

| Path | Purpose |
|---|---|
| `agent/core/` | runtime: tool SDK, session, llama client, structured output, logging |
| `agent/core/tool.ts` | `defineTool`, `Type`, `stringEnum`, `toToolResult`, schema validation |
| `agent/core/agent.ts` | stateful session facade with injectable loop |
| `agent/core/llama.ts` | llama.cpp HTTP client, model detection, timeout, retry |
| `agent/core/structured.ts` | one-shot JSON-schema output |
| `agent/core/schema.ts` | `parseTsSchema()` for `type Schema = { ... }` strings |
| `agent/core/logging.ts` | pino logging in the existing `role: text` / `Tool call ...` shape |
| `agent/core/loop.ts` | shared `AgentLoop`/`LoopContext` contract and `MaxStepsError` |
| `agent/react/` | native `tool_calls` ReAct loop |
| `agent/codeact/` | JS REPL code-act loop with generated tool docs and tool bindings |
| `agent/tools/` | `read`, `apply`, `search`, `bash` tool implementations |
| `agent/tools/editing/` | ast-grep definition lookup and create/replace/apply engine |
| `agent/tools/search.ts` | ripgrep-backed file/content search and AST symbol outline |
| `agent/tools/html.ts` | filtered HTML views with optional CSS selector extraction |

## Configure

```ts
import { LlamaClient } from "./agent";

const client = new LlamaClient({
  // defaults: http://127.0.0.1:8080/v1
  // env overrides: LLAMA_BASE_URL, LLAMA_MODEL, LLAMA_API_KEY
  timeoutMs: 10 * 60_000,
  retries: 1,
});
```

## Register a tool

```ts
import { defineTool, stringEnum, Type } from "./agent";

const add = defineTool({
  name: "add",
  description: "Add two integers.",
  parameters: Type.Object({
    a: Type.Integer({ description: "First number" }),
    b: Type.Integer({ description: "Second number" }),
  }),
  execute: (args) => args.a + args.b,
});

const status = defineTool({
  name: "set_status",
  description: "Set a task status.",
  parameters: Type.Object({
    status: stringEnum(["todo", "in-progress", "done"]),
  }),
  execute: ({ status }) => `status: ${status}`,
});
```

Tools can return strings, objects, or `toToolResult(value, isError)`.
Arguments are validated against `parameters` before `execute` runs.
Define a `reportResult` / `reportFailure` tool and pass it via the agent config to end the loop after a terminal call.

## ReAct agent

```ts
import { createReActAgent, LlamaClient } from "./agent";

const client = new LlamaClient();

const agent = createReActAgent({
  client,
  systemPrompt: "Be terse. Use tools when needed.",
  tools: [add],
  maxSteps: 12,
});

await agent.prompt("What is 2+3?");
console.log(agent.getLastAssistantText());
```

Replace the loop without changing callers:

```ts
const agent = createReActAgent({
  client,
  systemPrompt: "...",
  tools: [add],
  loop: myLoop, // same AgentLoop signature
});
```

The agent keeps message history and exposes `agent.messages`.

## Code-act REPL

```ts
import {
  applyTool,
  bashTool,
  createCodeActAgent,
  readTool,
  searchTool,
} from "./agent";

const agent = createCodeActAgent({
  client,
  systemPrompt: "Inspect and edit the project. Work in small steps.",
  tools: [readTool, applyTool, searchTool, bashTool],
  cwd: "/some/project",
});

await agent.prompt("Find the file that defines Greeter and describe it.");
```

The model writes `js` code blocks. Each block runs in a persistent `node:vm` REPL:

```js
const outline = await search({ mode: "symbols", path: "src" });
state.files = outline.split("\n").map((line) => line.split("\t")[0]);
return state.files;
```

Tools are available as `await read({...})` and `await tools.read({...})`, return their raw values, and are wrapped for logging and hooks. `state` persists across blocks; a response with no code block is final. Tool docs are generated from each `AnyTool.parameters`; `jsName` overrides the derived function name. Tool factories can be passed directly and are resolved once:

```ts
createCodeActAgent({
  client,
  systemPrompt: "...",
  tools: [
    () => renderTodoManagerTools(taskId, schema),
    () => initRagTool(dbPath, configs),
  ],
});
```

See `agent/smallmodelplan.md` for the small-model hardening roadmap.

## Structured output

```ts
import { structured, Type } from "./agent";

const person = await structured({
  client,
  schema: Type.Object({
    name: Type.String(),
    age: Type.Integer(),
  }),
  prompt: "Extract the person as JSON.",
});
```

Uses llama.cpp `response_format: json_schema`, validates locally, and retries only when `retries` is set. Use `structuredResult()` if you also need the raw response and attempt count.

## Built-in tools

```ts
import {
  applyTool,
  bashTool,
  createReActAgent,
  readTool,
  searchTool,
} from "./agent";

const agent = createReActAgent({
  client,
  systemPrompt: "You can inspect and edit files.",
  tools: [readTool, applyTool, searchTool, bashTool],
  cwd: "/some/project",
});
```

Paths are resolved inside `cwd`; `bash` runs through the existing sandbox.

`apply` replaces the old `write`/`edit` tools:

```ts
apply({ operation: "create", path: "src/new.ts", content: "..." })
apply({ operation: "overwrite", path: "src/new.ts", content: "..." })
apply({ operation: "replace", path: "README.md", oldText: "...", newText: "..." })
apply({
  operation: "replace_definition",
  path: "src/greet.ts",
  symbol: "Greeter.greet",
  kind: "method", // optional disambiguator
  replacement: "greet(name: string) { return name; }",
});
```

`replace_definition` supports `.ts`, `.tsx`, `.js`, and `.jsx`. It replaces the declaration only; `export`/`declare` wrappers, decorators, and attached comments are preserved. The edit is rejected if it introduces new syntax errors.

`read` has a symbol mode and a filtered HTML mode:

```ts
read({ path: "src/greet.ts", mode: "symbol", symbol: "Greeter.greet" })
read({ path: "page.html", mode: "filtered_html" })
read({ path: "page.html", mode: "filtered_html", selector: "main, article" })
```

`filtered_html` is not raw source. It streams the file through Bun's `HTMLRewriter` and returns a filtered HTML view with:

- `svg`, `script`, `style`, `noscript`, and `template` content removed
- comments and hidden nodes removed
- only `id`, `class`, `href`, `alt`, and `aria-label` attributes kept
- block-level formatting with indentation
- an optional CSS `selector` to return only matching elements
- a `maxChars` cap, default and maximum `10000`

`search` is the directory-level discovery tool:

```ts
search({ mode: "files", query: "greet" })        // fuzzy paths
search({ mode: "files", query: "*.tsx" })        // path glob
search({ mode: "content", query: "helloWorld" }) // grep-style text search
search({ mode: "symbols", path: "src", query: "Greeter", kind: "method" })
search({ mode: "symbols", path: "src" })         // full AST outline
```

It uses a local ripgrep binary from `@vscode/ripgrep`, respects `.gitignore` for file enumeration, and skips `node_modules` and `.git` by default.

## Tests

```bash
bun test                            # unit tests; integration dir is excluded
cd shared/integration && bun test   # live llama.cpp on :8080 (from repo root)
```
