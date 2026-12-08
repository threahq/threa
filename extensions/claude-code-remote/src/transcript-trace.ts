import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join } from "node:path"
import { redactAttachDirectives } from "@threahq/bot-runtime-client"

/**
 * Trace steps for a Claude Code turn, sourced from the session transcript.
 *
 * Claude Code appends every event of a session — thinking blocks, tool calls,
 * tool results, assistant text — as one JSON line to
 * `~/.claude/projects/<encoded-cwd>/<session>.jsonl`. Tailing that file gives
 * a structured, terminal-free view of what the session is doing, which this
 * module maps to Threa trace steps and ships through the SDK's `recordSteps`
 * (over the /bot socket) while a turn is in flight.
 *
 * Privacy model (mirrors pi-remote's): in the default `headline` mode no tool
 * payload leaves the machine. Tool calls ship a category headline plus at most
 * a file basename; shell commands, file contents, tool outputs, and thinking
 * bodies are replaced with "omitted for safety" markers carrying only size
 * telemetry. The opt-in `commands` mode includes only the Bash command field;
 * all other inputs and every tool result stay redacted. Assistant narration
 * ships in full in every mode, exactly as Pi ships its narration. It is prose
 * the model writes for the stream's reader, and it is the only surviving record
 * of a turn's final message when the model ends without calling `reply` (Kris's
 * ruling: redacting it left such turns showing nothing but an "omitted" stub).
 * Thinking stays withheld outside full mode because it can quote file contents
 * wholesale. The `full` mode ships everything; the channel enables it per-turn
 * for sealed (E2EE) turns, whose steps are ciphertext to the server.
 */

// Wire format shared with pi-remote and parsed by the frontend trace dialog
// (`apps/frontend/src/components/trace/trace-step.tsx`; canonical constants in
// `packages/types`). Duplicated here because @threahq/types is private and this
// package is published.
const TOOL_TRACE_FORMAT = "pi_tool_trace"
const SECTION_LABELS = {
  ARGUMENTS: "Arguments",
  OUTPUT: "Output",
  ERROR_OUTPUT: "Error output",
  DETAILS: "Details",
} as const
type SectionLabel = (typeof SECTION_LABELS)[keyof typeof SECTION_LABELS]
type Section = { label: SectionLabel; body: string; lang: string | null }

const TRACE_CONTENT_MAX_CHARS = 9_500
const COMMAND_TRACE_MAX_CHARS = 2_000
const COMMAND_HEADLINE_MAX_CHARS = 180
const DEFAULT_POLL_MS = 500
const DEFAULT_BIND_TIMEOUT_MS = 60_000
const DEFAULT_MAX_FRAMES_PER_TURN = 400
// While unbound, appended text is buffered per candidate so the whole turn can
// be replayed once the right file identifies itself. Turn prefixes are small;
// the cap only guards against a runaway writer in a candidate we never bind.
const MAX_UNBOUND_BUFFER_CHARS = 4_000_000
const MAX_LINE_CHARS = 2_000_000
// Only the most recently touched transcripts are worth watching — a project
// dir accumulates every historical session, and dead files never append.
const MAX_CANDIDATES = 12

export type RedactionMode = "headline" | "commands" | "full"

export interface TraceFrame {
  stepType: string
  content: string
  clientStepId?: string
  phase?: "started"
  durationMs?: number
}

export interface MappedStep extends TraceFrame {
  /** Presence status line for the strip (already from the fixed allowlist below — never free text). */
  statusText: string
}

export interface PendingToolCall {
  headline: string
  arguments: Section
  startedAt?: number
}

export interface MapContext {
  mode: RedactionMode
  /**
   * tool_use id → pending call, so a result finalizes its call's row with the
   * same headline and arguments. `null` marks a call whose result must be
   * skipped (the channel's own send/reply tools).
   */
  toolCalls: Map<string, PendingToolCall | null>
  /** The channel's own send/reply tool names — their payloads land in the stream as real messages, so trace rows would be noise. */
  ownTools: ReadonlySet<string>
}

/** Claude Code's project-dir encoding: every non-alphanumeric character becomes '-'. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-")
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function isSensitivePath(path: unknown): boolean {
  if (typeof path !== "string") return false
  return /(^|[\\/.])(?:env|npmrc|netrc|pypirc|pgpass|aws|credentials|config|secrets?|tokens?|keys?)(?:$|[.\\/-])/i.test(
    path
  )
}

function safeFileSummary(path: unknown): string {
  if (isSensitivePath(path)) return "sensitive file"
  const name = typeof path === "string" && path.trim() ? basename(path.trim()) : ""
  return name ? `file ${name}` : "file"
}

function safeToolName(toolName: string): string {
  return /^[A-Za-z0-9_-]{1,64}$/.test(toolName) ? toolName : "tool"
}

function truncateForTrace(text: string, max = TRACE_CONTENT_MAX_CHARS): string {
  if (text.length <= max) return text
  const omitted = text.length - max
  return `${text.slice(0, max).trimEnd()}\n\n…[truncated; ${omitted} more characters]`
}

/**
 * Serialize a structured tool trace under the content budget, trimming the
 * largest section first (ported from pi-remote so both runtimes emit the same
 * shape the trace dialog parses).
 */
function formatStructuredToolTrace(params: { headline: string; sections: Section[] }): string {
  const sections = params.sections.map((section) => ({ ...section, originalBody: section.body }))

  for (let attempt = 0; attempt < 24; attempt++) {
    const payload = JSON.stringify({
      format: TOOL_TRACE_FORMAT,
      headline: params.headline,
      sections: sections.map(({ originalBody: _originalBody, ...section }) => section),
    })
    if (payload.length <= TRACE_CONTENT_MAX_CHARS) return payload

    const largestIndex = sections.reduce(
      (largest, section, index) => (section.body.length > sections[largest]!.body.length ? index : largest),
      0
    )
    const largest = sections[largestIndex]
    if (!largest || largest.originalBody.length === 0) break

    const overflow = payload.length - TRACE_CONTENT_MAX_CHARS
    const currentVisibleLength = largest.body.includes("…[section truncated;")
      ? largest.body.indexOf("\n\n…[section truncated;")
      : largest.body.length
    const nextVisibleLength = Math.max(0, currentVisibleLength - Math.max(overflow + 256, 512))
    const omitted = largest.originalBody.length - nextVisibleLength
    largest.body = `${largest.originalBody.slice(0, nextVisibleLength).trimEnd()}\n\n…[section truncated; ${omitted} more characters]`
  }

  return JSON.stringify({
    format: TOOL_TRACE_FORMAT,
    headline: params.headline,
    sections: [{ label: SECTION_LABELS.DETAILS, body: "Trace content was too large to serialize safely.", lang: null }],
  })
}

function toolInputPath(input: unknown): unknown {
  if (!isObject(input)) return undefined
  return input.file_path ?? input.path ?? input.notebook_path
}

export function describeClaudeTool(name: string, input: unknown): { headline: string; statusText: string } {
  const lower = name.toLowerCase()
  const path = toolInputPath(input)
  switch (lower) {
    case "bash":
      return { headline: "Running shell command", statusText: "Running shell command…" }
    case "read":
      if (isSensitivePath(path)) return { headline: "Reading sensitive file", statusText: "Reading sensitive file…" }
      return { headline: `Reading ${safeFileSummary(path)}`, statusText: "Reading file…" }
    case "write":
      return { headline: `Writing ${safeFileSummary(path)}`, statusText: "Writing file…" }
    case "edit":
    case "notebookedit":
      return { headline: `Editing ${safeFileSummary(path)}`, statusText: "Editing file…" }
    case "grep":
    case "glob":
      return { headline: "Searching files", statusText: "Searching files…" }
    case "task":
    case "agent":
      return { headline: "Delegating to a subagent", statusText: "Using tool…" }
    case "webfetch":
      return { headline: "Fetching a web page", statusText: "Using tool…" }
    case "websearch":
      return { headline: "Searching the web", statusText: "Using tool…" }
    case "todowrite":
    case "taskcreate":
    case "taskupdate":
      return { headline: "Updating the task list", statusText: "Using tool…" }
    default: {
      const mcp = /^mcp__([A-Za-z0-9_-]+)__([A-Za-z0-9_-]+)$/.exec(name)
      if (mcp) return { headline: `Using ${mcp[1]}:${mcp[2]}`, statusText: "Using tool…" }
      return { headline: `Using ${safeToolName(name)}`, statusText: "Using tool…" }
    }
  }
}

function safeToolArgumentSummary(name: string, input: unknown): string {
  const lower = name.toLowerCase()
  if (lower === "bash") return "Shell command omitted for safety."
  if (lower === "read" || lower === "write" || lower === "edit" || lower === "notebookedit") {
    let action = "Edit"
    if (lower === "read") action = "Read"
    else if (lower === "write") action = "Write"
    return `${action} target: ${safeFileSummary(toolInputPath(input))}. File contents and patches omitted for safety.`
  }
  if (lower === "grep" || lower === "glob") return "Search arguments omitted for safety."
  return `Arguments for ${safeToolName(name)} omitted for safety.`
}

function bashCommand(input: unknown): string | undefined {
  if (!isObject(input) || typeof input.command !== "string") return undefined
  return input.command.trim() || undefined
}

function truncateCommandForTrace(command: string): string {
  if (command.length <= COMMAND_TRACE_MAX_CHARS) return command
  const marker = "\n\n…[trace content truncated]"
  return `${command.slice(0, COMMAND_TRACE_MAX_CHARS - marker.length).trimEnd()}${marker}`
}

function commandHeadline(command: string, fallback: string): string {
  const lines = command
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const firstLine = lines[0]?.replace(/\s+/g, " ")
  if (!firstLine) return fallback
  const extraLines = lines.length - 1
  const suffix = extraLines > 0 ? ` (+${extraLines} ${extraLines === 1 ? "line" : "lines"})` : ""
  const prefix = "Running "
  const available = COMMAND_HEADLINE_MAX_CHARS - prefix.length - suffix.length
  const summary =
    firstLine.length <= available ? firstLine : `${firstLine.slice(0, Math.max(0, available - 1)).trimEnd()}…`
  return `${prefix}${summary}${suffix}`
}

function textFromToolResult(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .map((part) => {
      if (typeof part === "string") return part
      if (!isObject(part) || !("type" in part)) return ""
      if (part.type === "text" && typeof part.text === "string") return part.text
      if (part.type === "image") return "[image output]"
      return ""
    })
    .filter(Boolean)
    .join("\n")
}

function summarizeToolOutput(output: string): string {
  const text = output.trim()
  if (!text) return "Tool produced no textual output."
  const lines = text.split("\n").length
  return `Tool output omitted for safety. Captured locally: ${text.length} characters across ${lines} ${lines === 1 ? "line" : "lines"}.`
}

function withheldThinking(length: number): string {
  return `Thinking content omitted for safety. Captured locally: ${length} characters.`
}

function toolUseStep(part: Record<string, unknown>, ctx: MapContext, timestamp?: number): MappedStep | null {
  const name = typeof part.name === "string" ? part.name : ""
  const id = typeof part.id === "string" ? part.id : ""
  if (!name) return null
  if (ctx.ownTools.has(name)) {
    if (id) ctx.toolCalls.set(id, null)
    return null
  }
  const described = describeClaudeTool(name, part.input)
  const command = name.toLowerCase() === "bash" ? bashCommand(part.input) : undefined
  const headline =
    ctx.mode === "commands" && command ? commandHeadline(command, described.headline) : described.headline

  let section: Section
  if (ctx.mode === "full") {
    section = {
      label: SECTION_LABELS.ARGUMENTS,
      body: truncateForTrace(JSON.stringify(part.input ?? {}, null, 1)),
      lang: "json",
    }
  } else if (ctx.mode === "commands" && command) {
    // Plaintext Arguments sections are hard-redacted by the API. Details is the
    // bounded, regex-scrubbed lane for an explicitly enabled command trace.
    section = {
      label: SECTION_LABELS.DETAILS,
      body: truncateCommandForTrace(command),
      lang: "bash",
    }
  } else {
    section = { label: SECTION_LABELS.ARGUMENTS, body: safeToolArgumentSummary(name, part.input), lang: null }
  }

  const content = formatStructuredToolTrace({ headline, sections: [section] })
  if (!id) return { stepType: "tool_call", content, statusText: described.statusText }
  ctx.toolCalls.set(id, { headline, arguments: section, startedAt: timestamp })
  return { stepType: "tool_call", phase: "started", clientStepId: id, content, statusText: described.statusText }
}

function toolResultStep(part: Record<string, unknown>, ctx: MapContext, timestamp?: number): MappedStep | null {
  const id = typeof part.tool_use_id === "string" ? part.tool_use_id : ""
  const call = ctx.toolCalls.get(id)
  ctx.toolCalls.delete(id)
  if (call === null) return null
  const isError = part.is_error === true
  const output = textFromToolResult(part.content)
  const body =
    ctx.mode === "full"
      ? truncateForTrace(output.trim() || "(no textual output)")
      : `${summarizeToolOutput(output)}${isError ? " Error details omitted for safety." : ""}`
  const outputSection: Section = {
    label: isError ? SECTION_LABELS.ERROR_OUTPUT : SECTION_LABELS.OUTPUT,
    body,
    lang: null,
  }
  const step: MappedStep = {
    stepType: isError ? "tool_error" : "tool_call",
    content: formatStructuredToolTrace({
      headline: call?.headline ?? "Used tool",
      sections: call ? [call.arguments, outputSection] : [outputSection],
    }),
    statusText: isError ? "Tool failed" : "Tool finished",
  }
  if (id) step.clientStepId = id
  if (call?.startedAt !== undefined && timestamp !== undefined) {
    step.durationMs = Math.max(0, Math.round(timestamp - call.startedAt))
  }
  return step
}

/**
 * Extract the error text from a synthetic API-error transcript line. Claude
 * Code records a dead model call (quota exhausted, overloaded, network) as an
 * assistant message flagged `isApiErrorMessage: true` whose text is the error
 * itself — the signal the quota carry-on machinery classifies.
 */
export function extractApiErrorText(raw: string): string | undefined {
  if (raw.length === 0 || raw.length > MAX_LINE_CHARS) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (!isObject(parsed) || parsed.isApiErrorMessage !== true || parsed.type !== "assistant") return undefined
  const message = parsed.message
  if (!isObject(message) || !Array.isArray(message.content)) return undefined
  const text = message.content
    .map((part) => (isObject(part) && part.type === "text" && typeof part.text === "string" ? part.text : ""))
    .filter(Boolean)
    .join("\n")
    .trim()
  return text || undefined
}

/**
 * Map one transcript JSONL line to trace steps. Unknown/irrelevant line types
 * (session metadata, snapshots, the echoed user prompt) map to nothing.
 */
export function mapTranscriptLine(raw: string, ctx: MapContext): MappedStep[] {
  if (raw.length === 0 || raw.length > MAX_LINE_CHARS) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!isObject(parsed)) return []
  const type = parsed.type
  if (type !== "assistant" && type !== "user") return []
  const message = parsed.message
  if (!isObject(message)) return []
  const content = message.content
  if (!Array.isArray(content)) return []
  const parsedTimestamp = typeof parsed.timestamp === "string" ? Date.parse(parsed.timestamp) : Number.NaN
  const timestamp = Number.isNaN(parsedTimestamp) ? undefined : parsedTimestamp

  const steps: MappedStep[] = []
  for (const part of content) {
    if (!isObject(part)) continue
    if (type === "assistant" && part.type === "thinking" && typeof part.thinking === "string") {
      // Current Claude Code persists thinking blocks with an empty body (only
      // the opaque signature), so this usually skips — the branch matters for
      // transcripts that do carry bodies.
      const text = part.thinking.trim()
      if (!text) continue
      steps.push({
        stepType: "thinking",
        content: ctx.mode === "full" ? truncateForTrace(text) : withheldThinking(text.length),
        statusText: "Thinking…",
      })
    } else if (type === "assistant" && part.type === "text" && typeof part.text === "string") {
      const text = part.text.trim()
      if (!text) continue
      // Narration ships unredacted in both modes (see the privacy model above).
      steps.push({
        stepType: "thinking",
        content: truncateForTrace(redactAttachDirectives(text)),
        statusText: "Composing response…",
      })
    } else if (type === "assistant" && part.type === "tool_use") {
      const step = toolUseStep(part, ctx, timestamp)
      if (step) steps.push(step)
    } else if (type === "user" && part.type === "tool_result") {
      const step = toolResultStep(part, ctx, timestamp)
      if (step) steps.push(step)
    }
  }
  return steps
}

interface Candidate {
  path: string
  offset: number
  /** Partial trailing line carried between reads. */
  remainder: string
  /** Appended text accumulated while unbound, replayed on bind. */
  buffered: string
}

export interface TranscriptTracerOptions {
  /** Defaults to `~/.claude/projects`. */
  projectsRoot?: string
  /** Defaults to `process.cwd()`. */
  cwd?: string
  mode?: RedactionMode
  pollMs?: number
  bindTimeoutMs?: number
  maxFramesPerTurn?: number
  /**
   * Ship a batch of frames for the in-flight turn. Return false when the turn
   * is no longer open — the tracer stops tailing for it.
   */
  emit: (invocationId: string, frames: TraceFrame[], statusText?: string) => Promise<boolean>
  /**
   * A synthetic API-error line landed for the in-flight turn (see
   * {@link extractApiErrorText}). Fired even when the frame budget is spent —
   * quota detection must not die with trace truncation.
   */
  onApiError?: (invocationId: string, text: string) => void
  /** This server's MCP registration key; Claude Code names its tools `mcp__<key>__<tool>`. */
  channelServerKey?: string
  log?: (message: string) => void
}

/**
 * Tails the session transcript while a turn is in flight and ships mapped
 * steps through `emit`.
 *
 * Binding: a cwd's project dir can hold transcripts of several live sessions
 * (two Claude sessions in one directory is the known identity-collision case),
 * so newest-mtime is not trusted. Instead, every candidate is watched from the
 * turn-start offset, and the file that echoes the delivered turn's
 * invocation id — Claude Code writes the injected prompt into the transcript —
 * is bound for the tracer's lifetime. Until binding, nothing is emitted;
 * the bound file's buffered prefix is replayed so no step is lost.
 */
export class TranscriptTracer {
  private readonly projectDir: string
  private readonly mode: RedactionMode
  private readonly pollMs: number
  private readonly bindTimeoutMs: number
  private readonly maxFramesPerTurn: number
  private readonly emit: TranscriptTracerOptions["emit"]
  private readonly onApiError: TranscriptTracerOptions["onApiError"]
  private readonly ownTools: ReadonlySet<string>
  private readonly log: (message: string) => void

  private bound: Candidate | undefined
  private candidates: Candidate[] = []
  private turn:
    | {
        invocationId: string
        mode?: RedactionMode
        emitted: number
        truncationNoted: boolean
        bindDeadline: number
        openStarts: Set<string>
      }
    | undefined
  private readonly toolCalls = new Map<string, PendingToolCall | null>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private polling = false

  constructor(options: TranscriptTracerOptions) {
    const root = options.projectsRoot ?? join(homedir(), ".claude", "projects")
    this.projectDir = join(root, encodeProjectDir(options.cwd ?? process.cwd()))
    this.mode = options.mode ?? "headline"
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS
    this.bindTimeoutMs = options.bindTimeoutMs ?? DEFAULT_BIND_TIMEOUT_MS
    this.maxFramesPerTurn = options.maxFramesPerTurn ?? DEFAULT_MAX_FRAMES_PER_TURN
    this.emit = options.emit
    this.onApiError = options.onApiError
    const key = options.channelServerKey
    this.ownTools = new Set(key ? [`mcp__${key}__send`, `mcp__${key}__reply`] : [])
    this.log = options.log ?? (() => undefined)
  }

  /**
   * Start (or re-window) tailing for a delivered turn. Call BEFORE the turn
   * content is pushed to the runtime. `mode` overrides the constructor default
   * for this turn only — a sealed (E2EE) turn runs `full` because its steps are
   * ciphertext to the server; the override never outlives the turn, so a
   * missed reset can't leak full detail into a later plaintext turn.
   */
  beginTurn(invocationId: string, mode?: RedactionMode): void {
    this.stopTimer()
    // Orphaned tool_use ids (a call whose result never streamed before the
    // turn ended) must not accumulate across a long-lived session; pairing is
    // per-turn, so a fresh turn starts with an empty map.
    this.toolCalls.clear()
    this.turn = {
      invocationId,
      mode,
      emitted: 0,
      truncationNoted: false,
      bindDeadline: Date.now() + this.bindTimeoutMs,
      openStarts: new Set(),
    }
    if (this.bound) {
      const fresh = this.snapshotCandidate(this.bound.path)
      if (fresh) {
        this.bound = fresh
      } else {
        // Bound file vanished (worktree cleanup, manual delete) — rebind.
        this.bound = undefined
      }
    }
    if (!this.bound) this.candidates = this.scanCandidates()
    this.schedule(this.pollMs)
  }

  /** The turn was answered; stop tailing (frames for a closed invocation are rejected server-side anyway). */
  endTurn(invocationId: string): void {
    if (this.turn?.invocationId !== invocationId) return
    this.turn = undefined
    this.stopTimer()
  }

  stop(): void {
    this.turn = undefined
    this.stopTimer()
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private schedule(delayMs: number): void {
    this.stopTimer()
    if (!this.turn) return
    this.timer = setTimeout(() => void this.poll(), delayMs)
  }

  private async poll(): Promise<void> {
    if (this.polling || !this.turn) return
    this.polling = true
    try {
      if (this.bound) await this.drainBound()
      else await this.tryBind()
    } catch (error) {
      this.log(`transcript trace poll failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      this.polling = false
      this.schedule(this.pollMs)
    }
  }

  private async drainBound(): Promise<void> {
    const turn = this.turn
    const bound = this.bound
    if (!turn || !bound) return
    const lines = this.readLines(bound)
    if (lines.length === 0) return
    await this.emitLines(lines)
  }

  private async tryBind(): Promise<void> {
    const turn = this.turn
    if (!turn) return
    // Rescan on every unbound poll: a fresh session's transcript is BORN at
    // its first turn — i.e. mid-window — so it can never be in the beginTurn
    // baseline. A file discovered after turn start reads from offset 0 (its
    // entire content belongs to the window, including the echo that already
    // landed); baseline files keep their turn-start snapshot so another
    // session's history is never read.
    const known = new Set(this.candidates.map((candidate) => candidate.path))
    for (const found of this.scanCandidates()) {
      if (!known.has(found.path)) this.candidates.push({ ...found, offset: 0 })
    }
    for (const candidate of this.candidates) {
      const appended = this.readAppended(candidate)
      if (appended) {
        candidate.buffered = (candidate.buffered + appended).slice(-MAX_UNBOUND_BUFFER_CHARS)
      }
      if (candidate.buffered.includes(turn.invocationId)) {
        this.bound = candidate
        this.candidates = []
        this.log(`transcript bound: ${basename(candidate.path)}`)
        // Replay the buffered prefix through the line splitter so the steps
        // that landed before binding are not lost.
        const replay = candidate.buffered
        candidate.buffered = ""
        const lines = this.splitLines(candidate, replay)
        if (lines.length > 0) await this.emitLines(lines)
        return
      }
    }
    if (Date.now() > turn.bindDeadline) {
      this.log(`transcript bind timed out for ${turn.invocationId} — tracing disabled for this turn`)
      this.turn = undefined
    }
  }

  private async emitLines(lines: string[]): Promise<void> {
    const turn = this.turn
    if (!turn) return
    const ctx: MapContext = { mode: turn.mode ?? this.mode, toolCalls: this.toolCalls, ownTools: this.ownTools }
    let frames: TraceFrame[] = []
    let statusText: string | undefined
    for (const line of lines) {
      if (this.onApiError) {
        const errorText = extractApiErrorText(line)
        if (errorText) this.onApiError(turn.invocationId, errorText)
      }
      for (const step of mapTranscriptLine(line, ctx)) {
        const { statusText: _statusText, ...frame } = step
        frames.push(frame)
        statusText = step.statusText
      }
    }
    if (frames.length === 0) return
    // Only finished frames count toward the cap. Past it, new starts are dropped,
    // but the finish of an already emitted start always goes out so no row is left
    // spinning, even if that overshoots the cap.
    let emitted = turn.emitted
    const kept: TraceFrame[] = []
    for (const frame of frames) {
      if (frame.phase === "started") {
        if (emitted >= this.maxFramesPerTurn || !frame.clientStepId) continue
        turn.openStarts.add(frame.clientStepId)
        kept.push(frame)
      } else if (frame.clientStepId && turn.openStarts.delete(frame.clientStepId)) {
        kept.push(frame)
        emitted += 1
      } else if (emitted < this.maxFramesPerTurn) {
        kept.push(frame)
        emitted += 1
      }
    }
    if (kept.length > 0) {
      frames = kept
    } else {
      if (!turn.truncationNoted) {
        turn.truncationNoted = true
        frames = [
          {
            stepType: "thinking",
            content: "Trace truncated for this turn: further steps omitted (still captured locally).",
          },
        ]
      } else {
        return
      }
    }
    turn.emitted = emitted
    const open = await this.emit(turn.invocationId, frames, statusText)
    if (!open && this.turn?.invocationId === turn.invocationId) {
      // Turn closed server-side (reply landed, timeout, or supersede).
      this.turn = undefined
    }
  }

  private scanCandidates(): Candidate[] {
    let names: string[]
    try {
      names = readdirSync(this.projectDir)
    } catch {
      return []
    }
    // Subagent transcripts (agent-*.jsonl) narrate delegated work, not this
    // session's turn — the Task tool_use row already marks the delegation.
    const files = names.filter((name) => name.endsWith(".jsonl") && !name.startsWith("agent-"))
    const withMtime = files
      .map((name) => {
        const path = join(this.projectDir, name)
        try {
          const stats = statSync(path)
          return { path, mtimeMs: stats.mtimeMs, size: stats.size }
        } catch {
          return undefined
        }
      })
      .filter((entry): entry is { path: string; mtimeMs: number; size: number } => entry !== undefined)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_CANDIDATES)
    return withMtime.map((entry) => ({ path: entry.path, offset: entry.size, remainder: "", buffered: "" }))
  }

  private snapshotCandidate(path: string): Candidate | undefined {
    try {
      const stats = statSync(path)
      return { path, offset: stats.size, remainder: "", buffered: "" }
    } catch {
      return undefined
    }
  }

  /** Read text appended since the candidate's offset. A shrunk file (rotation) resets the offset. */
  private readAppended(candidate: Candidate): string {
    let size: number
    try {
      size = statSync(candidate.path).size
    } catch {
      return ""
    }
    if (size < candidate.offset) candidate.offset = size
    if (size === candidate.offset) return ""
    let fd: number
    try {
      fd = openSync(candidate.path, "r")
    } catch {
      return ""
    }
    try {
      const length = Math.min(size - candidate.offset, 8_000_000)
      const buffer = Buffer.alloc(length)
      const read = readSync(fd, buffer, 0, length, candidate.offset)
      candidate.offset += read
      // A read can split a multibyte character at the boundary; the mangled
      // character lands inside a line whose body is redacted to a size anyway.
      return buffer.toString("utf8", 0, read)
    } finally {
      closeSync(fd)
    }
  }

  private readLines(candidate: Candidate): string[] {
    const appended = this.readAppended(candidate)
    if (!appended) return []
    return this.splitLines(candidate, appended)
  }

  /** Split appended text into complete lines, carrying a partial trailing line in the candidate's remainder. */
  private splitLines(candidate: Candidate, appended: string): string[] {
    const text = candidate.remainder + appended
    const parts = text.split("\n")
    candidate.remainder = parts.pop() ?? ""
    return parts.map((line) => line.trim()).filter((line) => line.length > 0)
  }
}
