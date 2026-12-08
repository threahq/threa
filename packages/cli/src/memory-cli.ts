import { MEMORY_API, ThreaApiClient } from "./api-client"
import { loadMemoryConfig, type MemoryConfig } from "./memory/config"
import { MEMORY_COMMANDS } from "./memory/commands"
import { defaultMemoryIo, type MemoryIo } from "./memory/connect"
import { serveMemoryMcp } from "./memory/mcp"
import {
  errorObject,
  extractOutputMode,
  runLeaf,
  stderrJson,
  UsageError,
  usageErrorText,
  writeRunResult,
  type RunResult,
} from "./output"

const REGISTRY = new Map(MEMORY_COMMANDS.map((c) => [c.name, c]))

function topHelp(): string {
  const width = Math.max(...MEMORY_COMMANDS.map((c) => c.name.length))
  return [
    "memory: search and recall the memos captured from a team's conversations, and search the messages themselves.",
    "",
    "Usage: memory <command> [args] [flags]",
    "",
    "Commands:",
    ...MEMORY_COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    "",
    "Global flags: -o json|text / --json (output mode, any position), --help (per-command help).",
    "Config: MEMORY_BASE_URL, MEMORY_API_KEY and MEMORY_WORKSPACE_ID (env, else the file in MEMORY_CONFIG, else " +
      "~/.threa/memory.json, mode 0600, which `memory connect --url <url>` writes).",
    "Run `memory <command> --help` for a command's flags.",
  ].join("\n")
}

export interface MemoryRunDeps {
  config?: MemoryConfig
  io?: MemoryIo
}

export async function run(rawArgv: string[], deps: MemoryRunDeps = {}): Promise<RunResult> {
  let argv: string[]
  let flagMode: ReturnType<typeof extractOutputMode>["mode"]
  try {
    ;({ argv, mode: flagMode } = extractOutputMode(rawArgv))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { exitCode: 2, stdout: "", stderr: stderrJson({ code: "USAGE", message }) }
  }

  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    return { exitCode: 0, stdout: `${topHelp()}\n`, stderr: "" }
  }

  const name = argv[0]!
  const command = REGISTRY.get(name)
  if (!command) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: stderrJson({ code: "UNKNOWN_COMMAND", message: `unknown command "${name}"`, hint: topHelp() }),
    }
  }
  const io = deps.io ?? defaultMemoryIo()
  return runLeaf(
    command,
    argv.slice(1),
    flagMode,
    async () => {
      const config = deps.config ?? loadMemoryConfig()
      return { ctx: { client: new ThreaApiClient({ ...config, product: MEMORY_API }), config, io }, output: "text" }
    },
    { io }
  )
}

async function main(): Promise<void> {
  const result = await run(process.argv.slice(2))
  writeRunResult(result)
  if (!result.serve) return
  let config: MemoryConfig
  try {
    config = loadMemoryConfig()
  } catch (error) {
    if (!(error instanceof UsageError)) throw error
    writeRunResult({ exitCode: 2, stdout: "", stderr: usageErrorText(error) })
    return
  }
  await serveMemoryMcp(config)
}

if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(stderrJson(errorObject(error)))
    process.exit(1)
  })
}
