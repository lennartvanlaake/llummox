# Small-model safety plan for the code-act loop

Reference plan for making the `codeact/` REPL reliable with small, error-prone
models that are good at writing JavaScript but sensitive to large contexts and
complex APIs.

The basic loop already lives in `shared/agent/codeact/`. This document lists the
hardening work to layer on top.

## The six rules the model should need

| Concept | Rule |
|---|---|
| Call a tool | `await name({ ... })` |
| Remember something | `state.key = value` |
| Send data back | `return value` |
| Finish | reply with no code block |
| Recover | read the error and change the code |
| Get help | `return help("name")` |

Anything that adds a seventh rule should be justified by an eval failure.

## A. Shrink the always-on context

- Do not put JSON schemas or long descriptions in the system prompt.
- Always-on docs: one line per tool, sorted, grouped by namespace.
- `help("read")` returns the full description, parameter meanings, and one
  copy-paste example.
- `help()` returns the one-line list.
- If there are more than ~12 tools, hide optional ones from the always-on list
  and rely on `help()`.
- Generate docs once per run and inject them into a cloned system message so the
  prompt prefix stays stable.

Example always-on line:

```
read({ path, mode?, symbol?, selector?, maxChars?, offset?, limit? }) — read file/AST/filtered HTML
```

## B. Simple facades over complex tools

Small models fail on union schemas and mode switches. Expose small,
single-purpose functions over the existing tools:

```js
create({ path, content })
overwrite({ path, content })
replace({ path, oldText, newText })
replaceDefinition({ path, symbol, replacement })

read({ path })
readSymbol({ path, symbol })
readHtml({ path, selector?, maxChars? })

findFiles({ query })
grep({ query, path? })
symbols({ query, path? })
```

Implement them as bindings over the existing `AnyTool`, not as new
implementations:

```ts
const create = bind(applyTool, {
  jsName: "create",
  description: "Create a new file.",
  parameters: Type.Object({ path: Type.String(), content: Type.String() }),
  map: ({ path, content }) => ({ operation: "create", path, content }),
});
```

For code-act, expose only the simple facade, not both the facade and the
mega-tool. Choice overload is a failure mode.

## C. Repair arguments instead of failing

Add a conservative coercion layer before validation:

| Input mistake | Repair |
|---|---|
| `max_chars`, `maxChars`, `filePath` | fuzzy-match to the schema key; rename and add a warning to the observation |
| `"FILE"` for enum `"file"` | case-insensitive enum match |
| `"100"` for an integer | numeric coercion |
| `"true"` / `"false"` for boolean | boolean coercion |
| `read("src/a.ts")` when the tool has one required `path` | wrap as `{ path: "src/a.ts" }` |
| extra unknown field | reject with `unknown field "x"; expected one of ...` |

Keep the repair list short and documented. Include a warning in the observation
when a repair happens:

```
warning: interpreted max_chars as maxChars
```

## D. Make every error teach the next step

Avoid stack traces and raw JSON-schema dumps. Put the hint in the observation.

| Failure | Observation |
|---|---|
| Unknown direct name (`reed`) | `ERROR: read is not defined. hint: did you mean read? available: read, apply, search, bash` |
| Unknown namespace name (`tools.reed`) | `ERROR: unknown tool "reed". Did you mean read?` |
| Missing required arg | `ERROR: read: missing required "path". hint: read({ path: "src/a.ts" })` |
| Wrong arg type | `ERROR: read: "path" must be a string; got 42.` |
| Wrong enum | `ERROR: mode must be one of "file", "symbol", "filtered_html"; got "FILE".` |
| Syntax error | `ERROR: SyntaxError at line 3: Unexpected token "}". line 3: const x = {;` |
| TS transpile error | same, but include the original TS line |
| `import` / `require` | `ERROR: imports are not available. hint: use the preloaded tools.` |
| `process` / `fetch` | `ERROR: process is not available. hint: use a tool instead.` |
| Forgot `await` | `ERROR: x is a Promise, not a value. hint: const x = await read(...)` |
| No return | `returned: undefined. hint: add return value to send data back.` |

For direct-name errors, do not proxy the global object. A global Proxy that
answers `has` for every string breaks `typeof console` and similar feature
checks. Catch `ReferenceError: X is not defined` in the harness, run a
closest-match against the binding names, and append the hint. The `tools`
namespace Proxy can throw the suggestion directly.

## E. Guardrails tuned for small models

| Guard | Default | Behavior |
|---|---|---|
| `maxSteps` | 12–16 | throw `MaxStepsError` as today |
| `timeoutMs` per block | 10s | vm timeout for sync loops + `Promise.race` deadline for async |
| `maxCodeChars` | 4000 | reject before execution: "write a smaller step" |
| `maxCodeLines` | 60 | same |
| `maxBlocksPerStep` | 2 | execute at most two fences, then observe |
| `maxObservationChars` | 2000–4000 | head 70% / tail 30% truncation with `[truncated N chars]` |
| `maxToolCallsPerRun` | 30 | throw `ToolCallBudgetError` |
| `maxConsecutiveErrors` | 3 | stop with `CodeActStuckError` instead of burning steps |
| `maxHistorySteps` | 6–8 | drop old observations, keep system + recent pairs |

Repeat detection: hash `jsName + stableStringify(args)`. On the second identical
call, append `warning: identical call repeated`. On the third, throw
`RepeatedToolCallError` with the last result.

Do not auto-retry side-effecting tools. Feed the error back and let the model
change the code. Auto-retry on `apply` can duplicate writes.

## F. REPL helpers that reduce cognitive load

Keep the surface tiny, and make every helper `await`-safe so "always await"
stays the only rule:

```js
state                    // persistent object
await help("read")       // full docs; help() lists one-liners
await sleep(500)         // bounded, no raw timers
console.log(...)         // captured into observation
tools.read(...)          // fuzzy namespace; tools.update_task works
read(...)                // direct name
```

Optional:

- `finish(value)` — stop immediately and use `value` as the final text.
- `state.keys()` — returns `Object.keys(state)`, a cheap memory aid.

Make `help` and `listTools` synchronous; `await help(...)` still works.

## G. A short prompt for small models

Keep the rules and one full example. Small models copy examples more reliably
than they follow prose.

````md
You solve tasks by writing small JavaScript steps in ```js fences.
Each block runs in a persistent REPL. Tools are functions; always await them.

Rules:
- One small step per block. Use `return` to send a value back.
- Use `state` for values you need later.
- If a call fails, read the error and change the code. Do not repeat it.
- Call `help("toolName")` if you are unsure of arguments.
- No import, require, process, or fetch.
- When done, reply with the final answer and no code block.

Example:
```js
const paths = await search({ mode: "files", query: "*.ts" });
state.paths = paths.split("\n").filter(Boolean);
return state.paths.slice(0, 5);
```
````

If a second example is needed, make it an error-and-fix example.

## H. Tool-design rules for this pattern

- Few, small tools. Expose only the tools relevant to the current role.
- Flat arguments, few required fields.
- Lowercase enum literals.
- Return raw, bounded values.
- Use `examples` and `returns` on `defineTool`.
- Use `jsName` overrides. For factories, use the record key as the hint:
  `{ updateTaskTool }` → `updateTask`, `{ reportBlock }` → `reportBlock`.
  Precedence: explicit `jsName` > factory key hint > normalized `name`.
- Replace `jsCommand`/`eval` tools. `updateTaskData` currently takes a JS string
  and evals it. In code-act, return the data object and let the model mutate it
  directly, or accept the object as an argument.
- Make mutation results explicit: `Created`, `Overwrote`, `Edited`, `No changes`.

## I. Test the failure modes, not just the happy path

Add an eval suite with a scripted fake model that makes each common mistake and
assert the observation contains the useful hint:

1. Unknown direct name → suggestion.
2. Unknown `tools.*` name → suggestion.
3. Wrong arg key → repaired with warning.
4. Wrong enum case → coerced.
5. Missing required arg → exact example hint.
6. Forgot `await` on intermediate value → Promise hint.
7. Missing code fence → nudge instead of silent stop.
8. Unclosed `js` fence → still execute.
9. Syntax error → line/column hint.
10. Repeated identical tool call → warning, then abort.
11. Infinite loop → timeout.
12. Oversized block → rejected with "write a smaller step".
13. Three consecutive errors → `CodeActStuckError`.

Then run one real small model through the same cases. Measure steps-to-success
and repeated-call rate, not just pass/fail.

## Implementation order

1. `help()` / compact docs, one-line signatures, full detail on demand.
2. The six-rule prompt and one example.
3. Simple bindings (`create`, `replace`, `readSymbol`, etc.).
4. Argument repair and the error-hint table.
5. Terse observations with hard size caps.
6. Repeat detection and consecutive-error budget.
7. Syntax-error formatter and TS diagnostics.
8. The scripted fault-injection eval suite.

## Verified runtime notes

- Bun 1.4.4 supports `node:vm`; `process`, `require`, and `fetch` are not
  defined inside the context.
- `vm.Script(..., { timeout })` stops synchronous infinite loops. Async hangs
  need a host-side `Promise.race` deadline.
- Injected host functions expose the host realm through `.constructor`, so
  `node:vm` is not a security boundary. This is acceptable in the current
  high-trust environment; move the REPL into `bwrap` or QuickJS if that changes.
- `Bun.Transpiler` accepts top-level `return`, so TypeScript can be transpiled
  before wrapping the block in the async REPL function.
