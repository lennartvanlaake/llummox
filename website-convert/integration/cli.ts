import { $ } from "bun";
import { exists, mkdir, readdir } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import pretty from "pino-pretty";
import { IntegrationRunner, TEST_NAMES } from "./runner.ts";
import { logger, setLogger } from "../../shared/utils.ts";

const FIXTURES_DIR = new URL("./fixtures/", import.meta.url).pathname;
const ARCHIVE_DIR = new URL("./test-archive/", import.meta.url).pathname;
const LOG_DIR = join(ARCHIVE_DIR, "logs");
const VALID_TASKS = ["research", "targetResearch", "build", "repair"] as const;

async function main() {
  // Pretty-print pino JSON logs across all commands
  setLogger(pino(pretty({ colorize: true, translateTime: "HH:MM:ss" })));

  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    usage();
    process.exit(args.length === 0 ? 1 : 0);
  }

  const cmd = args[0];
  const rest = args.slice(1);

  if (rest.includes("-h") || rest.includes("--help")) {
    switch (cmd) {
      case "run":
        runHelp();
        break;
      default:
        usage();
    }
    process.exit(0);
  }

  switch (cmd) {
    case "run":
      return runCmd(rest);
    case "list":
      return listCmd(rest);
    case "listlogs":
      return listLogsCmd();
    case "inspect":
      return inspectCmd(rest);
    case "completions":
      return completionsCmd(rest);
    default:
      usage();
      process.exit(1);
  }
}

function usage() {
  console.log(`
Usage:
  bun run integration run [options]
  bun run integration list
  bun run integration listlogs
  bun run integration inspect <checkpoint>
  bun run integration completions <bash|zsh>

Run options:
  --fixture <name>      Fixture name (e.g. tuesday, mvk, leer)
  --url <url>           Website URL for the fixture
  --test <name>         Test to run (default: plan). Available: ${TEST_NAMES.join(", ")}
  --run-until <task>    Stop after this task: ${VALID_TASKS.join(" | ")}
  --resume <checkpoint> Resume from a saved checkpoint (name or path)
  --no-archive          Skip saving a checkpoint after run (default: save)

Run "bun run integration run -h" for examples.
`);
}

function runHelp() {
  console.log(`
integration run — run an integration test with optional checkpointing

Usage:
  bun run integration run [options]

Examples:

  Run with default checkpointing (saved automatically):
    bun run integration run --fixture tuesday

  Run without saving a checkpoint:
    bun run integration run --fixture tuesday --no-archive

  Stop after the research phase (inspect DB, then resume):
    bun run integration run --fixture tuesday --run-until research

  Resume from that checkpoint and continue to the build phase:
    bun run integration run --fixture tuesday \\
      --resume tuesday-2026-12-21-research --run-until build

  List all saved checkpoints:
    bun run integration list

  Inspect a checkpoint's table counts:
    bun run integration inspect tuesday-2026-12-21-research

Options:
  --fixture <name>      Fixture directory name (default: tuesday)
  --url <url>           Website URL (default: https://<fixture>.example.com)
  --test <name>         Test to run (default: plan)
                        Available: ${TEST_NAMES.join(", ")}
  --run-until <task>    Stop after this task completes
                        Values: ${VALID_TASKS.join(" | ")}
  --resume <name>       Resume from a checkpoint name (omit .db suffix)
  --no-archive          Skip saving a checkpoint (default: save one)
  -h, --help            Show this help
`);
}

// ---- run ----
async function runCmd(args: string[]) {
  // Mirror every log line into an archived, non-colored copy
  await mkdir(LOG_DIR, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const logPath = join(LOG_DIR, `run-${ts}.log`);
  const logStream = createWriteStream(logPath);
  setLogger(pino({ level: "debug" }, pino.multistream([
    pretty({ colorize: true, translateTime: "HH:MM:ss", sync: true }),
    pretty({ colorize: false, translateTime: "HH:MM:ss", destination: logStream, sync: true }),
  ])));
  process.stderr.write(`Logging to ${logPath}\n`);

  const opts = parseFlags(args);
  const fixture = asStr(opts.fixture) ?? "tuesday";
  const url = asStr(opts.url) ?? `https://${fixture}.example.com`;
  const testName = asStr(opts.test) ?? "plan";

  const runner = new IntegrationRunner({
    fixture,
    url,
    projectsBase: FIXTURES_DIR,
    archiveDir: ARCHIVE_DIR,
  });

  try {
    await runner.setup(asStr(opts.resume));
    const meta = await runner.runUntil(asStr(opts["run-until"]), testName);

    if (!opts["no-archive"]) {
      const label = asStr(opts["run-until"]) ?? "complete";
      const checkpointName = await runner.checkpoint(label);
      const checkpointPath = join(ARCHIVE_DIR, `${checkpointName}.db`);
      const parts = [
        "bun run integration run",
        `--fixture ${fixture}`,
        `--resume ${checkpointPath}`,
      ];
      const testArg = asStr(opts.test);
      if (testArg) parts.push(`--test ${testArg}`);
      logger.info(`Resume with: ${parts.join(" ")}`);
    }

    logger.info(`Completed tasks: ${meta.completedTasks.join(", ") || "(none)"}`);
  } finally {
    await runner.teardown();
    await new Promise<void>((resolve) => logStream.end(resolve));
  }
}

// ---- list ----
async function listCmd(args: string[]) {
  const isTsv = args.includes("--tsv") || args.includes("--tsv-names");
  const checkpoints = await IntegrationRunner.listCheckpoints(ARCHIVE_DIR);

  if (checkpoints.length === 0) {
    if (!isTsv) console.log("No checkpoints found in", ARCHIVE_DIR);
    return;
  }

  if (isTsv) {
    for (const cp of checkpoints) {
      const tasks = cp.completedTasks.join(",");
      console.log(`${cp.name}\t${cp.timestamp}\t${cp.fixture}\t${tasks}`);
    }
  } else {
    console.log(`Checkpoints in ${ARCHIVE_DIR}:`);
    console.log("");
    for (const cp of checkpoints) {
      const tasks = cp.completedTasks.join(", ") || "(empty)";
      console.log(`  ${cp.name}`);
      console.log(`    fixture: ${cp.fixture}  tasks: ${tasks}  ${cp.timestamp}`);
    }
  }
}

// ---- listlogs ----
async function listLogsCmd() {
  if (!(await exists(LOG_DIR))) {
    console.log(`No logs found in ${LOG_DIR}`);
    return;
  }

  const files = (await readdir(LOG_DIR))
    .filter((name) => name.endsWith(".log"))
    .map(async (name) => {
      const stat = await Bun.file(join(LOG_DIR, name)).stat();
      return { name, size: stat.size, mtime: stat.mtimeMs };
    });
  const logs = await Promise.all(files);
  logs.sort((a, b) => b.mtime - a.mtime);

  if (logs.length === 0) {
    console.log(`No logs found in ${LOG_DIR}`);
    return;
  }

  console.log(`Logs in ${LOG_DIR} (newest first):`);
  console.log("");
  for (const log of logs) {
    const when = new Date(log.mtime).toISOString().replace("T", " ").slice(0, 19);
    const size = log.size < 1024
      ? `${log.size} B`
      : log.size < 1024 * 1024
        ? `${(log.size / 1024).toFixed(1)} KB`
        : `${(log.size / 1024 / 1024).toFixed(1)} MB`;
    console.log(`  ${log.name}  ${when}  ${size}`);
  }
}

// ---- inspect ----
async function inspectCmd(args: string[]) {
  const name = args[0];
  if (!name) {
    console.error("Usage: bun run integration inspect <checkpoint-name>");
    process.exit(1);
  }

  const dbPath = name.endsWith(".db")
    ? join(ARCHIVE_DIR, name)
    : join(ARCHIVE_DIR, `${name}.db`);

  if (!(await exists(dbPath))) {
    console.error(`Checkpoint not found: ${dbPath}`);
    process.exit(1);
  }

  // Print summary via sqlite3 or fallback
  try {
    const { stdout, stderr } = await $`sqlite3 ${dbPath} -header -column "
      SELECT 'tasks' AS tbl, COUNT(*) AS cnt FROM tasks
      UNION ALL
      SELECT 'subtasks', COUNT(*) FROM subtasks
      UNION ALL
      SELECT 'task_checks', COUNT(*) FROM task_checks
      UNION ALL
      SELECT 'llm_calls', COUNT(*) FROM llm_calls
      UNION ALL
      SELECT 'projects', COUNT(*) FROM projects;
    "`.quiet();
    console.log(stdout.toString());
  } catch {
    // Fallback: print file size
    const stat = await Bun.file(dbPath).stat();
    console.log(`Checkpoint: ${name}`);
    console.log(`Size: ${(stat.size / 1024).toFixed(0)} KB`);
    console.log(`Path: ${dbPath}`);
    console.log("\nRun 'sqlite3 <path>' to inspect manually.");
  }
}

// ---- completions ----
async function completionsCmd(args: string[]) {
  const shell = args[0] ?? "bash";

  const taskList = VALID_TASKS.join(" ");
  const testList = TEST_NAMES.join(" ");
  let fixtureList = "";
  try {
    const { readdir } = await import("node:fs/promises");
    fixtureList = (await readdir(FIXTURES_DIR)).join(" ");
  } catch {}

  if (shell === "bash") {

    console.log(`_integration_cli() {
  local cur=\${COMP_WORDS[COMP_CWORD]}
  local prev=\${COMP_WORDS[COMP_CWORD-1]}

  if [[ $COMP_CWORD -eq 1 ]]; then
    COMPREPLY=($(compgen -W "run list inspect completions" -- "$cur"))
    return
  fi

  case $prev in
    run)
      COMPREPLY=($(compgen -W "--fixture --url --test --run-until --resume --no-archive --help" -- "$cur"))
      ;;
    inspect|completions)
      ;;
    --fixture|-f)
      COMPREPLY=($(compgen -W "${fixtureList}" -- "$cur"))
      ;;
    --test)
      COMPREPLY=($(compgen -W "${testList}" -- "$cur"))
      ;;
    --run-until)
      COMPREPLY=($(compgen -W "${taskList}" -- "$cur"))
      ;;
    --resume|--from)
      local names=$(bun run integration list --tsv-names 2>/dev/null | cut -f1)
      COMPREPLY=($(compgen -W "$names" -- "$cur"))
      ;;
  esac
}
complete -F _integration_cli integration
complete -F _integration_cli "bun run integration"`);
  } else if (shell === "zsh") {
    console.log(`#compdef integration
_integration() {
  local state
  typeset -A opt_args

  _arguments \\
    '1: :->command' \\
    '*: :->args'

  case $state in
    command)
      _values 'command' run list inspect completions
      ;;
    args)
      case \${words[1]} in
        run)
          _arguments \\
            '--fixture[Fixture name]:fixture:(${fixtureList})' \\
            '--url[Website URL]' \\
            '--test[Test to run]:test:(${testList})' \\
            '--run-until[Stop after task]:task:(${taskList})' \\
            '--resume[Resume from checkpoint]:checkpoint:_integration_checkpoints' \\
            '--no-archive[Skip saving a checkpoint]'
          ;;
      esac
      ;;
  esac
}

_integration_checkpoints() {
  local names=(\${("")$(bun run integration list --tsv-names 2>/dev/null | cut -f1)})
  _describe 'checkpoint' names
}

compdef _integration integration`);
  } else {
    console.error(`Unknown shell: ${shell}. Use bash or zsh.`);
    process.exit(1);
  }
}

// ---- helpers ----

function asStr(v: string | boolean | undefined): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function parseFlags(args: string[]): Record<string, string | boolean> {
  const opts: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a || !a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = args[i + 1];
    if (val && !val.startsWith("--")) {
      opts[key] = val;
      i++;
    } else {
      opts[key] = true;
    }
  }
  return opts;
}

process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED REJECTION — this is a bug. Full details:");
  console.error(reason);
  process.exit(1);
});

process.on("uncaughtException", (error) => {
  console.error("UNCAUGHT EXCEPTION — this is a bug. Full details:");
  console.error(error);
  process.exit(1);
});

main().catch((err) => {
  console.error("CLI error:", err);
  if (err instanceof Error && err.stack) {
    console.error(err.stack);
  }
  process.exit(1);
});
