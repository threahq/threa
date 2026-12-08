import { parseArgs, type ParseArgsConfig } from "node:util"
import { OUTPUT_MODES, type OutputMode, type ThreaConfig } from "./config"
import type { ThreaApiClient } from "./api-client"
import type { KeyStoreChoice } from "./e2e-keys"
import { ISO_INSTANT_FORMAT, toIsoInstant } from "./ops"
import type { RefResolver } from "./resolver"
import type { SealedStreams } from "./sealed"
import type { TokenStore } from "./token-store"
import { toErrorShape, type ErrorShape } from "./tools/result"

/** Exit 2: the invocation or its config is wrong, so retrying it unchanged cannot succeed. */
export class UsageError extends Error {
  readonly code: string
  readonly hint?: string
  constructor(message: string, extra: { code?: string; hint?: string } = {}) {
    super(message)
    this.name = "UsageError"
    this.code = extra.code ?? "USAGE"
    this.hint = extra.hint
  }
}

export interface CommandContext {
  client: ThreaApiClient
  resolver: RefResolver
  config: ThreaConfig
  tokenStore: TokenStore
  /** Reads piped stdin for a `-` content arg. Injectable so tests feed content without a real pipe. */
  readStdin: () => Promise<string>
  /** Opens and seals end-to-end-encrypted bodies with the key this machine holds. */
  sealed: (choice: KeyStoreChoice) => SealedStreams
}

export type ParseOptions = NonNullable<ParseArgsConfig["options"]>

export interface CommandSpec<C = CommandContext> {
  name: string
  summary: string
  usage: string
  help: string
  options: ParseOptions
  /** `mcp serve` runs a long-lived server the run() seam cannot buffer. */
  serve?: boolean
  /** Command needs no workspace config (no API calls) — run() skips loadConfig. */
  noConfig?: boolean
  run(ctx: C, positionals: string[], values: Record<string, unknown>): Promise<unknown>
  render?(payload: unknown): string
}

/** One verb under a noun (`threa <noun> <verb>`): its own flags, help, and run. */
export interface VerbSpec<C = CommandContext> {
  name: string
  summary: string
  usage: string
  help: string
  options: ParseOptions
  run(ctx: C, positionals: string[], values: Record<string, unknown>): Promise<unknown>
  render?(payload: unknown): string
}

export interface RunResult {
  exitCode: number
  stdout: string
  stderr: string
  /** `mcp serve` runs a long-lived server the caller must start after run() returns. */
  serve?: boolean
}

/**
 * Sets the exit code instead of calling `process.exit()`: exiting at once drops whatever stdout still has queued
 * for a pipe beyond its 64 KiB buffer, so the bin must return and let the process end once the writes drain.
 */
export function writeRunResult(result: RunResult): void {
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  process.exitCode = result.exitCode
}

export function usageErrorText(error: UsageError, fallbackHint?: string): string {
  const hint = error.hint ?? fallbackHint
  return stderrJson({ code: error.code, message: error.message, ...(hint === undefined ? {} : { hint }) })
}

/**
 * Parses one command's flags and runs it: help, serve and no-config leaves short-circuit before `connect`
 * builds the command's context. Exit 2 for a UsageError (bad flags or config), 1 for anything else.
 */
export async function runLeaf<C>(
  leaf: CommandSpec<C> | VerbSpec<C>,
  args: string[],
  flagMode: OutputMode | undefined,
  connect: () => Promise<{ ctx: C; output: OutputMode }>,
  /** The part of the context serve and no-config leaves get, since they never load config. */
  localCtx: Partial<C> = {}
): Promise<RunResult> {
  let parsed
  try {
    parsed = parseArgs({
      args,
      options: withGlobalOptions(leaf.options),
      allowPositionals: true,
      strict: true,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { exitCode: 2, stdout: "", stderr: stderrJson({ code: "USAGE", message, hint: leaf.usage }) }
  }

  const values = parsed.values as Record<string, unknown>
  const positionals = parsed.positionals

  if (values.help === true) {
    return { exitCode: 0, stdout: `${leaf.help}\n`, stderr: "" }
  }

  const serve = (leaf as CommandSpec<C>).serve === true
  const noConfig = (leaf as CommandSpec<C>).noConfig === true
  const local = localCtx as C
  try {
    if (serve) {
      await leaf.run(local, positionals, values)
      return { exitCode: 0, stdout: "", stderr: "", serve: true }
    }
    if (noConfig) {
      const payload = await leaf.run(local, positionals, values)
      return { exitCode: 0, stdout: `${formatSuccess(leaf, payload, { mode: flagMode ?? "text" })}\n`, stderr: "" }
    }
    const { ctx, output } = await connect()
    const payload = await leaf.run(ctx, positionals, values)
    return { exitCode: 0, stdout: `${formatSuccess(leaf, payload, { mode: flagMode ?? output })}\n`, stderr: "" }
  } catch (error) {
    if (error instanceof UsageError) {
      return { exitCode: 2, stdout: "", stderr: usageErrorText(error, leaf.usage) }
    }
    return { exitCode: 1, stdout: "", stderr: stderrJson(errorObject(error)) }
  }
}

/** A noun command that owns named verb subcommands (`threa messages send …`). */
export interface NounSpec {
  name: string
  summary: string
  verbs: VerbSpec[]
}

export type ErrorObject = ErrorShape

export const errorObject = toErrorShape

export function formatSuccess(
  spec: { render?(payload: unknown): string },
  payload: unknown,
  opts: { mode: OutputMode }
): string {
  if (opts.mode === "json" || !spec.render) return JSON.stringify(payload, null, 2)
  try {
    return spec.render(payload)
  } catch {
    return JSON.stringify(payload, null, 2)
  }
}

const GLOBAL_OPTIONS: ParseOptions = {
  help: { type: "boolean", short: "h" },
}

/**
 * Pulls the position-independent output flags (`--json`, `-o/--output json|text`)
 * out of argv before command routing, so `threa --json streams list` works the
 * same as `threa streams list --json`. Everything after a literal `--` is left
 * untouched. Later flags win when both forms appear.
 */
export function extractOutputMode(argv: string[]): { argv: string[]; mode?: OutputMode } {
  const rest: string[] = []
  let mode: OutputMode | undefined
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token === "--") {
      rest.push(...argv.slice(i))
      break
    }
    if (token === "--json") {
      mode = "json"
      continue
    }
    let value: string | undefined
    if (token === "-o" || token === "--output") {
      value = argv[++i]
      if (value === undefined) throw new UsageError(`${token} requires a value: ${OUTPUT_MODES.join("|")}`)
    } else if (token.startsWith("-o=") || token.startsWith("--output=")) {
      value = token.slice(token.indexOf("=") + 1)
    } else {
      rest.push(token)
      continue
    }
    if (!(OUTPUT_MODES as readonly string[]).includes(value)) {
      throw new UsageError(`-o/--output must be one of ${OUTPUT_MODES.join("|")}, got "${value}"`)
    }
    mode = value as OutputMode
  }
  return { argv: rest, mode }
}

export function withGlobalOptions(options: ParseOptions): ParseOptions {
  return { ...options, ...GLOBAL_OPTIONS }
}

export function intFlag(values: Record<string, unknown>, name: string, max?: number): number | undefined {
  const v = values[name]
  if (v === undefined) return undefined
  const n = Number(v)
  if (!Number.isInteger(n) || n < 1 || (max !== undefined && n > max)) {
    const expected = max === undefined ? "a positive integer" : `an integer from 1 to ${max}`
    throw new UsageError(`--${name} must be ${expected}, got "${String(v)}"`)
  }
  return n
}

export function stringFlag(values: Record<string, unknown>, name: string): string | undefined {
  const v = values[name]
  return typeof v === "string" ? v : undefined
}

/** The flag's value as a UTC instant, so the service's datetime check never sees a date-only or offset form. */
export function instantFlag(values: Record<string, unknown>, name: string): string | undefined {
  const v = stringFlag(values, name)
  if (v === undefined) return undefined
  const instant = toIsoInstant(v)
  if (instant === undefined) throw new UsageError(`--${name} must be ${ISO_INSTANT_FORMAT}, got "${v}"`)
  return instant
}

export function boolFlag(values: Record<string, unknown>, name: string): boolean {
  return values[name] === true
}

export function arrayFlag(values: Record<string, unknown>, name: string): string[] | undefined {
  const v = values[name]
  if (Array.isArray(v) && v.length > 0) return v as string[]
  return undefined
}

export function kvPairs(pairs: string[], label = "metadata"): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of pairs) {
    const eq = pair.indexOf("=")
    if (eq <= 0) throw new UsageError(`${label} must be key=value, got "${pair}"`)
    out[pair.slice(0, eq)] = pair.slice(eq + 1)
  }
  return out
}

/** Formats a JSON error object as the single stderr line-block both error paths emit. */
export function stderrJson(obj: ErrorObject): string {
  return `${JSON.stringify(obj, null, 2)}\n`
}

export function enumFlag<T extends string>(
  values: Record<string, unknown>,
  name: string,
  allowed: readonly T[]
): T | undefined {
  const v = stringFlag(values, name)
  if (v === undefined) return undefined
  if (!(allowed as readonly string[]).includes(v)) {
    throw new UsageError(`--${name} must be one of ${allowed.join("|")}, got "${v}"`)
  }
  return v as T
}

export function enumArrayFlag<T extends string>(
  values: Record<string, unknown>,
  name: string,
  allowed: readonly T[]
): T[] | undefined {
  const arr = arrayFlag(values, name)
  if (arr === undefined) return undefined
  for (const v of arr) {
    if (!(allowed as readonly string[]).includes(v)) {
      throw new UsageError(`--${name} must be one of ${allowed.join("|")}, got "${v}"`)
    }
  }
  return arr as T[]
}

/** ISO datetime → local `YYYY-MM-DD HH:mm` for human text output; "" when absent/invalid. */
export function fmtTimestamp(iso: unknown): string {
  if (typeof iso !== "string") return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

interface RenderStreamRef {
  id?: string
  name?: string
}

/** `root › stream` scope label from enriched stream refs; falls back to ids, "" when unenriched. */
export function streamLabel(row: {
  stream?: RenderStreamRef
  rootStream?: RenderStreamRef
  streamId?: unknown
}): string {
  const name = row.stream?.name ?? row.stream?.id ?? (typeof row.streamId === "string" ? row.streamId : undefined)
  if (!name) return ""
  const root = row.rootStream?.name ?? row.rootStream?.id
  return root && root !== name ? `${root} › ${name}` : name
}

/** Collapses whitespace and truncates for one-line previews. */
export function snippet(text: unknown, max = 160): string {
  if (typeof text !== "string") return ""
  const collapsed = text.replace(/\s+/g, " ").trim()
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
}

export function cursorFooter(p: { hasMore?: boolean; cursor?: string | null }, flag: string): string[] {
  return p.hasMore && p.cursor ? [`… more (--${flag} ${p.cursor})`] : []
}

export function renderList<T>(
  payload: unknown,
  formatRow: (row: T) => string,
  opts: { empty: string; cursorFlag?: string }
): string {
  const p = payload as { data?: T[]; hasMore?: boolean; cursor?: string | null }
  const lines = (p.data ?? []).map(formatRow)
  if (opts.cursorFlag) lines.push(...cursorFooter(p, opts.cursorFlag))
  return lines.join("\n") || opts.empty
}
