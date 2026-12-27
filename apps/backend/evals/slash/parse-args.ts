export const EVAL_SUITES = [
  "companion",
  "stream-naming",
  "boundary-extraction",
  "multimodal-vision",
  "memo-classifier",
  "memorizer",
  "brief-correction",
  "doc-edit",
  "voice-polish",
] as const

export const DEFAULT_SUITE = "boundary-extraction"

export const MAX_RUNS = 12
export const MAX_MODELS = 4
export const MAX_PARALLEL = 8

const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]*$/

export interface ParsedEvalCommand {
  args: string[]
  echo: string
}

export class EvalCommandError extends Error {}

function intInRange(raw: string, flag: string, min: number, max: number): string {
  if (!/^\d+$/.test(raw)) throw new EvalCommandError(`\`${flag}\` expects an integer, got \`${raw}\`.`)
  const n = Number(raw)
  if (n < min || n > max) throw new EvalCommandError(`\`${flag}\` must be between ${min} and ${max}, got ${n}.`)
  return String(n)
}

function splitList(raw: string, label: string): string[] {
  const parts = raw.split(",")
  if (parts.some((p) => p === "")) {
    throw new EvalCommandError(`${label} list must be comma-separated with no spaces (got \`${raw}\`).`)
  }
  return parts
}

function unitFloat(raw: string, flag: string): string {
  if (!/^(0(\.\d+)?|1(\.0+)?)$/.test(raw)) {
    throw new EvalCommandError(`\`${flag}\` must be a number between 0.0 and 1.0, got \`${raw}\`.`)
  }
  return raw
}

export function parseEvalCommand(body: string): ParsedEvalCommand {
  const firstLine = (body ?? "").trim().split("\n")[0]?.trim() ?? ""
  const withoutPrefix = firstLine.replace(/^\/eval\b/, "")
  if (withoutPrefix === firstLine) {
    throw new EvalCommandError("Command must start with `/eval`.")
  }

  const tokens = withoutPrefix.split(/\s+/).filter(Boolean)

  let suite: string | undefined
  let cases: string | undefined
  let models: string | undefined
  let runs: string | undefined
  let parallel: string | undefined
  let temperature: string | undefined
  let minPassRate: string | undefined

  const takeValue = (flag: string, i: number): string => {
    const v = tokens[i + 1]
    if (v === undefined || v.startsWith("-")) throw new EvalCommandError(`\`${flag}\` requires a value.`)
    return v
  }

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    switch (t) {
      case "-s":
      case "--suite": {
        const v = takeValue(t, i++)
        if (!(EVAL_SUITES as readonly string[]).includes(v)) {
          throw new EvalCommandError(`Unknown suite \`${v}\`. Valid: ${EVAL_SUITES.join(", ")}.`)
        }
        suite = v
        break
      }
      case "-c":
      case "--case": {
        const ids = splitList(takeValue(t, i++), "Case")
        for (const id of ids) {
          if (!CASE_ID.test(id)) throw new EvalCommandError(`Invalid case id \`${id}\`.`)
        }
        cases = ids.join(",")
        break
      }
      case "-m":
      case "--model": {
        const ids = splitList(takeValue(t, i++), "Model")
        if (ids.length > MAX_MODELS) {
          throw new EvalCommandError(`At most ${MAX_MODELS} models can be compared at once (got ${ids.length}).`)
        }
        for (const id of ids) {
          if (!MODEL_ID.test(id)) throw new EvalCommandError(`Invalid model id \`${id}\`.`)
        }
        models = ids.join(",")
        break
      }
      case "-r":
      case "--runs":
        runs = intInRange(takeValue(t, i++), t, 1, MAX_RUNS)
        break
      case "-p":
      case "--parallel":
        parallel = intInRange(takeValue(t, i++), t, 1, MAX_PARALLEL)
        break
      case "-t":
      case "--temperature":
        temperature = unitFloat(takeValue(t, i++), t)
        break
      case "--min-pass-rate":
        minPassRate = unitFloat(takeValue(t, i++), t)
        break
      default:
        throw new EvalCommandError(`Unknown argument \`${t}\`. Supported: -s -c -m -r -p -t --min-pass-rate.`)
    }
  }

  const args: string[] = []
  args.push("-s", suite ?? DEFAULT_SUITE)
  if (cases) args.push("-c", cases)
  if (models) args.push("-m", models)
  if (runs) args.push("-r", runs)
  if (parallel) args.push("-p", parallel)
  if (temperature) args.push("-t", temperature)
  if (minPassRate) args.push("--min-pass-rate", minPassRate)

  return { args, echo: `/eval ${args.join(" ")}`.trim() }
}

if (import.meta.main) {
  try {
    const parsed = parseEvalCommand(process.env.EVAL_COMMAND ?? "")
    process.stdout.write(parsed.args.join(" "))
  } catch (error) {
    process.stderr.write(error instanceof EvalCommandError ? error.message : String(error))
    process.exit(1)
  }
}
