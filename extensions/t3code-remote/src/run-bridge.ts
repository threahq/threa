import { createHash, randomUUID } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import {
  type AdoptRuntimeRunInput,
  type AdoptRuntimeRunResult,
  type DecisionOutcome,
  type DecisionRequestInput,
  type DeliveredTurn,
  type DownloadedAttachment,
  type RuntimeDescriptor,
  type SendResult,
  type StepFrame,
  type ToolTraceSection,
  type TraceMode,
  DecisionAbandonedError,
  NO_RESPONSE_SENTINEL,
  endsWithNoResponse,
  isTerminalPostError,
  StepBatcher,
  parseReactDirectives,
  redactAttachDirectives,
  toolTraceContent,
} from "@threahq/remote-session"
import { T3AuthError } from "./auth"
import type { T3Access } from "./config"
import { type CardAnswer, questionCard } from "./question-card"
import {
  T3ToolError,
  type ImageAttachment,
  type ModelSelection,
  type RunStatus,
  type T3Client,
  type T3Tools,
  type ThreadItem,
  type ThreadSummary,
} from "./t3-client"

/** The slice of `RemoteSession` the bridge drives, so tests can stand in a fake. */
export interface BridgeSession {
  readonly rootStreamId?: string
  adoptRuntimeRun(input: AdoptRuntimeRunInput): Promise<AdoptRuntimeRunResult>
  postToInvocation(invocationId: string, body: { content: string; clientMessageId: string }): Promise<void>
  endTurn(invocationId: string, finalText?: string): Promise<SendResult>
  recordSteps(invocationId: string, frames: StepFrame[], statusText?: string): Promise<boolean>
  reply(invocationId: string, text: string): Promise<SendResult>
  sendInterim(invocationId: string, text: string): Promise<SendResult>
  /** Whether the stream is end-to-end encrypted, so only a turn can post to it. */
  isEncrypted(streamId: string): Promise<boolean>
  failTurn(invocationId: string, errorMessage: string): Promise<boolean>
  requestDecision(input: DecisionRequestInput, opts?: { signal?: AbortSignal }): Promise<DecisionOutcome>
  react(input: { emoji: string; messageId: string; remove?: boolean }): Promise<void>
  /** Hold the stream's open turns past their idle timeout. */
  keepAlive(streamId: string): void
}

/** A `/spawn`'s fresh thread, waiting for its Threa thread's first turn. */
export interface PendingSpawn {
  title: string
  model?: ModelSelection
}

/**
 * What survives a restart: the T3 thread each Threa stream talks to, the `/model` new threads launch on, pending
 * spawns, and how far each thread's runs reached Threa.
 */
export interface ThreadState {
  threads: Record<string, string>
  attachments?: Record<string, Record<string, string>>
  model?: ModelSelection
  /** Keyed by the `/spawn` message until its thread's first turn arrives, then by that thread's stream. */
  spawns?: Record<string, PendingSpawn>
  /** Keyed by T3 thread: the run whose outcome, and every earlier run's, reached Threa. */
  delivered?: Record<string, string>
  /** Keyed by T3 thread: runs after its delivered mark that already posted, so a restart doesn't post them again. */
  posted?: Record<string, string[]>
  /** Runs whose final outcome has not yet been accepted by Threa. */
  owed?: Record<string, string[]>
}

export interface ThreadStore {
  load(): ThreadState
  save(state: ThreadState): void
}

export const T3CODE_RUNTIME: RuntimeDescriptor = {
  kind: "t3code",
  manifest: { output: { reply: true, trace: true, sources: false } },
  busyStatusText: "Working in T3 Code…",
  shutdownErrorMessage: "T3 Code connector shut down",
  maxConcurrentTurns: 4,
}

export type RunTraceMode = TraceMode | "full"

const WAIT_TIMEOUT_MS = 2000
const MAX_CARD_WAIT_MS = 30_000
const MAX_CONSECUTIVE_POLL_FAILURES = 150
const READ_PAGE_LIMIT = 100
const RECENT_RUNS_LIMIT = 10
const MAX_CHARS_PER_ITEM = 8000
const IMAGE_MIME_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"])
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_IMAGES_PER_MESSAGE = 8
export const TERMINAL_RUN_STATUSES = new Set<string>(["completed", "failed", "cancelled", "interrupted", "rolled_back"])
const GOING_RUN_STATUSES = new Set<string>(["preparing", "queued", "starting", "running", "waiting"])
const UNANSWERED_MESSAGE = "T3 Code asked a question that went unanswered."
const OPEN_ITEM_STATUSES = new Set<string>(["idle", "pending", "running", "waiting"])
const TOOLS: Record<string, { label: string; statusText: string }> = {
  command_execution: { label: "Shell command", statusText: "Running a command…" },
  background_command: { label: "Background command", statusText: "Running a command…" },
  file_change: { label: "File change", statusText: "Editing files…" },
  dynamic_tool: { label: "Tool call", statusText: "Using a tool…" },
  web_search: { label: "Web search", statusText: "Searching the web…" },
  file_search: { label: "File search", statusText: "Searching files…" },
  subagent: { label: "Subagent", statusText: "Running a subagent…" },
  delegated_task: { label: "Delegated task", statusText: "Delegating a task…" },
  background_task: { label: "Background task", statusText: "Running a background task…" },
  monitor: { label: "Monitor", statusText: "Monitoring…" },
  todo_list: { label: "Todo list", statusText: "Updating the todo list…" },
}
const NOTE_TYPES = new Set(["reasoning", "system_notice", "compaction", "error"])
const WAIT_NOTICES: Record<string, string> = {
  approval_request:
    "T3 Code is waiting for an approval. Threa can't approve T3 Code requests, so approve or decline it in T3 Code and this turn carries on.",
  secret_request:
    "T3 Code is waiting for a secret. Threa can't pass secrets to T3 Code, so enter it in T3 Code and this turn carries on.",
}
const RUN_STATE_TEXT: Partial<Record<RunStatus | "idle", string>> = {
  queued: "Queued in T3 Code, waiting for an earlier run…",
  preparing: "Preparing in T3 Code…",
  starting: "Starting in T3 Code…",
  waiting: "Waiting for input in T3 Code…",
}
const UPDATE_PREFIX = "THREA_UPDATE:"

function isUpdate(text: string | null | undefined): boolean {
  return parseReactDirectives(text ?? "")
    .text.trimStart()
    .startsWith(UPDATE_PREFIX)
}

function withoutUpdatePrefix(text: string): string {
  const stripped = parseReactDirectives(text).text
  return isUpdate(stripped) ? stripped.trimStart().slice(UPDATE_PREFIX.length).trim() : stripped
}

const PREAMBLE = [
  "You are answering through Threa, a chat app: your final message is posted there as the reply and renders as GitHub-flavored markdown.",
  "To attach a file to the reply, put a line `THREA_ATTACH: /absolute/path/to/file` in it. Local paths and file: links are not downloadable links in Threa.",
  `To stay silent, reply exactly ${NO_RESPONSE_SENTINEL}.`,
  `Your messages before the final one are not posted, except one that starts with ${UPDATE_PREFIX}, which is posted right away: use it to keep the user posted on longer work.`,
  "To react to a message with an emoji, put a line `THREA_REACT: msg_id :emoji:` in any message, with the id each message is headed or listed with; `THREA_UNREACT: msg_id :emoji:` removes it.",
  "A run that starts without a message from Threa, such as one started when background work finishes, has its final message posted there too.",
].join(" ")

function stepIdFor(itemId: string): string {
  return `t3_${createHash("sha256").update(itemId).digest("hex").slice(0, 32)}`
}

/** The API caps `clientMessageId` at 128 chars; T3 item ids run longer than that. */
const CLIENT_MESSAGE_ID_MAX = 128

function updateClientMessageId(itemId: string): string {
  const id = `t3upd-${itemId}`
  if (id.length <= CLIENT_MESSAGE_ID_MAX) return id
  return `t3upd-${createHash("sha256").update(itemId).digest("hex").slice(0, 32)}`
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0]!.trim()
}

function todoProgress(text: string): string | undefined {
  const statuses = text.split("\n").flatMap((line) => /^\[(\w+)\] /.exec(line)?.slice(1) ?? [])
  if (statuses.length === 0) return undefined
  return `${statuses.filter((status) => status === "completed").length}/${statuses.length} done`
}

function toolStepContent(item: ThreadItem, mode: RunTraceMode): string {
  const { label } = TOOLS[item.type]!
  const text = item.text ?? ""
  if (item.type === "command_execution" || item.type === "background_command") {
    if (mode === "headline") return toolTraceContent({ headline: label, sections: [] })
    const command = firstLine(text).replace(/^\$ /, "")
    return toolTraceContent({
      headline: item.title ?? command,
      sections:
        mode === "commands"
          ? [{ label: "Details", body: command, lang: "bash" }]
          : [{ label: "Output", body: text, lang: null }],
    })
  }
  const sections: ToolTraceSection[] = mode === "full" ? [{ label: "Details", body: text, lang: null }] : []
  const detail = toolDetail(item, text, mode)
  if (detail) return toolTraceContent({ headline: `${label}: ${detail}`, sections })
  return toolTraceContent({ headline: mode === "full" ? (item.title ?? label) : label, sections })
}

function toolDetail(item: ThreadItem, text: string, mode: RunTraceMode): string | undefined {
  switch (item.type) {
    case "file_change":
      return firstLine(text).split("/").pop()
    case "todo_list":
      return todoProgress(text)
    case "subagent":
      return mode === "headline" ? undefined : (item.title ?? undefined)
  }
  return undefined
}

function noteFrame(item: ThreadItem, mode: RunTraceMode): StepFrame {
  const text = item.text ?? ""
  switch (item.type) {
    case "reasoning":
      return { stepType: "thinking", content: mode === "full" ? text : "" }
    case "error":
      return {
        stepType: "tool_error",
        content: toolTraceContent({ headline: "Error", sections: [{ label: "Error output", body: text, lang: null }] }),
      }
    default:
      return { stepType: "thinking", content: item.title ?? text }
  }
}

/**
 * Turns a turn's T3 items into Threa trace frames. A turn starts as one run and
 * also owns the runs T3 continues it with (a restart, or a steer T3 started as its
 * own run). An assistant message is held until a later item shows it was
 * narration; the one still held when the last run settles is the reply.
 */
export class RunTrace {
  private readonly emitted = new Map<string, "started" | "final">()
  readonly runIds: Set<string>
  held?: ThreadItem
  /** Finished `THREA_UPDATE:` messages, and requests only T3 Code can answer, not yet posted. */
  readonly updates: ThreadItem[] = []
  /** Finished assistant messages, in the order the agent wrote them, whose `THREA_REACT:` lines are not applied yet. */
  readonly finished: ThreadItem[] = []
  /** The item ids of questions still waiting on an answer. */
  readonly questions = new Set<string>()
  /** The item ids of requests still waiting on an answer given in T3 Code. */
  readonly waits = new Set<string>()
  lastError?: string
  /** Whether T3 began the run: its opening message is an item, and a run dropped from the queue has none. */
  started = false
  /** The chips of tools still running, by item id, in the order they started. */
  private readonly runningTools = new Map<string, string>()

  /**
   * @param postedItems items already read before a run was picked up mid-flight; updates superseded by them
   * belonged to the cut-off turn.
   */
  constructor(
    runId: string,
    private readonly mode: RunTraceMode,
    private readonly postedItems: ReadonlySet<string> = new Set()
  ) {
    this.runIds = new Set([runId])
  }

  /** The chip of the tool that started last and still runs, else the busy one. */
  get statusText(): string {
    return [...this.runningTools.values()].at(-1) ?? T3CODE_RUNTIME.busyStatusText
  }

  owns(item: ThreadItem): boolean {
    return item.runId !== null && this.runIds.has(item.runId)
  }

  observe(item: ThreadItem): StepFrame[] {
    if (!this.owns(item)) return []
    this.started = true
    if (item.type === "checkpoint") return []
    if (this.emitted.get(item.itemId) === "final") return []
    const frames: StepFrame[] = []
    if (this.held && item.position > this.held.position) {
      const cutOff = this.postedItems.has(item.itemId)
      if (isUpdate(this.held.text)) {
        if (!cutOff) this.updates.push(this.held)
      } else {
        frames.push({
          stepType: "thinking",
          content: redactAttachDirectives(parseReactDirectives(this.held.text ?? "").text),
        })
      }
      if (!cutOff) this.finished.push(this.held)
      this.emitted.set(this.held.itemId, "final")
      this.held = undefined
    }
    const open = OPEN_ITEM_STATUSES.has(item.status ?? "")
    const chip = TOOLS[item.type]?.statusText
    if (open && chip) this.runningTools.set(item.itemId, chip)
    else this.runningTools.delete(item.itemId)
    if (item.type === "assistant_message") {
      this.held = item
    } else if (item.type in WAIT_NOTICES) {
      if (!open) this.waits.delete(item.itemId)
      else if (!this.waits.has(item.itemId)) {
        this.waits.add(item.itemId)
        this.updates.push(this.mode === "headline" ? { ...item, text: null, nextTextOffset: null } : item)
      }
    } else if (item.type === "user_input_request") {
      if (open) this.questions.add(item.itemId)
      else this.questions.delete(item.itemId)
    } else if (item.type in TOOLS) {
      const clientStepId = stepIdFor(item.itemId)
      const content = toolStepContent(item, this.mode)
      if (!open) {
        frames.push({ stepType: item.status === "failed" ? "tool_error" : "tool_call", clientStepId, content })
        this.emitted.set(item.itemId, "final")
      } else if (!this.emitted.has(item.itemId)) {
        frames.push({ stepType: "tool_call", phase: "started", clientStepId, content })
        this.emitted.set(item.itemId, "started")
      }
    } else if (NOTE_TYPES.has(item.type) && !open) {
      if (item.type === "error") this.lastError = item.text ?? undefined
      frames.push(noteFrame(item, this.mode))
      this.emitted.set(item.itemId, "final")
    }
    return frames.filter((frame) => frame.content.length > 0)
  }
}

export interface T3TurnRunnerOptions {
  client: T3Client
  session: BridgeSession
  access: T3Access
  /** Threads launch into this T3 project; unset, each launches in its own scratch folder. */
  projectId?: string
  traceMode: TraceMode
  sealedFullTrace: boolean
  threadStore?: ThreadStore
  onModelNoted?: () => void
  log?: (message: string) => void
  sleep?: (ms: number) => Promise<void>
}

interface ActivityCursor {
  itemId: string
}

interface Relay {
  ready: ReturnType<typeof Promise.withResolvers<void>>
  runId: string
  queue: string[]
  from: ActivityCursor | undefined
  abort: AbortController
  read: Pick<OpenRun, "threadId" | "trace" | "cursor">
}

interface OpenRun {
  threadId: string
  runId: string
  streamId: string
  trace: RunTrace
  abort: AbortController
  runtimeOrigin?: boolean
  delivered?: boolean
  steers: Set<Promise<boolean>>
  cursor?: ActivityCursor
  asking?: {
    done: Promise<void>
    abort: AbortController
    requestId?: string
    answerTyped?: (text: string) => boolean
  }
  asked: Set<string>
  endedAsking?: boolean
  answerRunId?: string
  unanswered?: string
  before: Set<string>
  aheadRelay?: Relay
}

/**
 * One Threa turn to one T3 Code run. `deliverTurn` resolves at admission; the run
 * is then followed in the background by polling its thread's activity, tracing
 * its items as steps, and its settled state closes the Threa turn.
 */
export class T3TurnRunner {
  private readonly client: T3Client
  private readonly session: BridgeSession
  private readonly options: T3TurnRunnerOptions
  private readonly log: (message: string) => void
  private readonly sleep: (ms: number) => Promise<void>
  private state: ThreadState
  private readonly cursors = new Map<string, ActivityCursor>()
  private readonly threadModels = new Map<string, string>()
  private readonly admitting = new Map<string, { abort: AbortController; streamId: string }>()
  readonly runs = new Map<string, OpenRun>()
  private readonly accounted = new Map<string, Set<string>>()
  private readonly unprompted = new Map<string, Relay>()
  private readonly encrypted = new Map<string, boolean>()
  private readonly cutOff = new Map<string, ReadonlySet<string>>()
  private readonly settling = new Set<OpenRun>()
  private readonly undelivered = new Set<string>()
  private readonly watchErrors = new Map<string, string>()
  private readonly attaching = new Map<string, Promise<string>>()
  private watching = false
  private generation = 0

  constructor(options: T3TurnRunnerOptions) {
    this.options = options
    this.client = options.client
    this.session = options.session
    this.log = options.log ?? (() => {})
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.state = options.threadStore?.load() ?? { threads: {} }
  }

  threadFor(streamId: string): string | undefined {
    return this.state.threads[streamId]
  }

  get model(): ModelSelection | undefined {
    return this.state.model
  }

  setModel(model: ModelSelection): void {
    this.saveState({ ...this.state, model })
  }

  /**
   * New threads launch on a model a thread is switched to in T3, or on the first one seen when none is set. A thread
   * that merely keeps its model, like a running one /model couldn't move, never overrides the pick.
   */
  private noteModel({ threadId, providerInstanceId: instanceId, model }: ThreadSummary): void {
    const key = `${instanceId}::${model}`
    const seen = this.threadModels.get(threadId)
    this.threadModels.set(threadId, key)
    if (seen === key || (seen === undefined && this.state.model)) return
    if (this.state.model?.instanceId === instanceId && this.state.model.model === model) return
    this.saveState({ ...this.state, model: { instanceId, model } })
    this.options.onModelNoted?.()
  }

  /** The turn answering `sourceMessageId` launches a fresh thread rather than forking the scratchpad's. */
  queueSpawn(sourceMessageId: string, spawn: PendingSpawn): void {
    this.requireLaunchModel(spawn.model ?? this.state.model)
    this.saveState({ ...this.state, spawns: { ...this.state.spawns, [sourceMessageId]: spawn } })
  }

  dropSpawn(sourceMessageId: string): void {
    const { [sourceMessageId]: _dropped, ...spawns } = this.state.spawns ?? {}
    this.saveState({ ...this.state, spawns })
  }

  /** The stream's next turn launches a fresh thread. */
  forgetThread(streamId: string): void {
    const relay = this.unprompted.get(this.state.threads[streamId] ?? "")
    if (relay) {
      relay.abort.abort()
      this.release(relay)
    }
    const { [streamId]: threadId, ...threads } = this.state.threads
    const delivered = { ...this.state.delivered }
    const posted = { ...this.state.posted }
    const owed = { ...this.state.owed }
    if (threadId) {
      delete delivered[threadId]
      delete posted[threadId]
      delete owed[threadId]
      this.undelivered.delete(threadId)
    }
    this.saveState({
      ...this.state,
      threads,
      delivered,
      posted,
      ...(this.state.attachments && threadId
        ? { attachments: Object.fromEntries(Object.entries(this.state.attachments).filter(([id]) => id !== threadId)) }
        : {}),
      ...(this.state.owed ? { owed: Object.keys(owed).length ? owed : undefined } : {}),
    })
  }

  /**
   * Queues T3's own `/compact` turn on the thread. Its run is accounted for, so nothing is posted for it; it stays in
   * admission meanwhile so a look at the thread can't relay the run before that.
   */
  async compact(streamId: string, threadId: string): Promise<void> {
    const admission = new AbortController()
    const key = `compact:${randomUUID()}`
    this.admitting.set(key, { abort: admission, streamId })
    try {
      if (!this.accounted.has(threadId)) await this.unaccountedRuns(threadId)
      if (admission.signal.aborted) return
      const { runId } = await this.client.call("t3_thread_send", { threadId, message: "/compact", mode: "queue" })
      this.account(threadId, [runId])
      if (admission.signal.aborted) this.stopRun(threadId, runId)
    } finally {
      this.admitting.delete(key)
    }
  }

  hasOpenTurns(streamId?: string): boolean {
    const inScope = (candidate: string) => streamId === undefined || candidate === streamId
    return (
      [...this.runs.values()].some((run) => inScope(run.streamId)) ||
      [...this.admitting.values()].some((pending) => inScope(pending.streamId))
    )
  }

  /** Whether a run T3 started by itself is being posted to the stream. */
  isRelaying(streamId: string): boolean {
    return this.unprompted.has(this.state.threads[streamId] ?? "")
  }

  openRuns(): OpenRun[] {
    return [...this.runs.values()]
  }

  /**
   * Once T3 takes the text it belongs to the open turn: when the run already
   * ended, T3 starts it as the next run and the turn follows that one instead.
   */
  async steer(
    text: string,
    streamId: string,
    attachments: DownloadedAttachment[],
    options?: { edit?: boolean; answer?: string }
  ): Promise<boolean> {
    const run = this.openRuns().find((open) => open.streamId === streamId)
    if (!run) return false
    if (!options?.edit && attachments.length === 0 && run.asking?.answerTyped?.(options?.answer ?? text)) return true
    const steering = this.steerInto(run, text, attachments, options?.edit === true)
    run.steers.add(steering)
    try {
      return await steering
    } finally {
      run.steers.delete(steering)
    }
  }

  private async steerInto(
    run: OpenRun,
    text: string,
    attachments: DownloadedAttachment[],
    edit: boolean
  ): Promise<boolean> {
    const images = await this.uploadImages(attachments)
    if (run.abort.signal.aborted) return false
    try {
      const sent = images.length
        ? await this.client.call("t3_thread_send_attachments", {
            threadId: run.threadId,
            message: `${PREAMBLE}\n\n${text}`,
            attachments: images,
          })
        : await this.sendText(run.threadId, `${PREAMBLE}\n\n${text}`, edit)
      if (run.abort.signal.aborted) this.stopRun(run.threadId, sent.runId)
      else if (sent.runId !== run.runId && !this.relaying(run.threadId, sent.runId)) {
        if (this.accounted.get(run.threadId)?.has(sent.runId)) run.trace.runIds.add(sent.runId)
        else adopt(run, sent.runId)
      }
      return true
    } catch (error) {
      if (error instanceof T3ToolError && error.code === "thread_not_sendable") return false
      throw error
    }
  }

  /**
   * A run that can't take a steer leaves a message for the next turn. An edit can't wait: the SDK
   * restarts what it can't apply, and that restart comes back as a plain message, which a card
   * would take as its answer. So it runs after the active run instead.
   */
  private async sendText(threadId: string, message: string, edit: boolean) {
    try {
      return await this.client.call("t3_thread_send", { threadId, message, mode: "steer" })
    } catch (error) {
      if (!edit || !(error instanceof T3ToolError && error.code === "thread_not_sendable")) throw error
      return this.client.call("t3_thread_send", { threadId, message, mode: "queue" })
    }
  }

  /** Drop every open run in scope before stopping it, so its follower never replies to the closed turn. */
  interrupt(streamId?: string): boolean {
    const inScope = (candidate: string) => streamId === undefined || candidate === streamId
    for (const pending of this.admitting.values()) if (inScope(pending.streamId)) pending.abort.abort()
    for (const [invocationId, run] of [...this.runs.entries()]) {
      if (!inScope(run.streamId)) continue
      run.abort.abort()
      this.runs.delete(invocationId)
      this.account(run.threadId, run.trace.runIds)
      this.stopChain(run)
    }
    return true
  }

  get busy(): boolean {
    return this.runs.size > 0 || this.admitting.size > 0 || this.unprompted.size > 0 || this.settling.size > 0
  }

  shutdown(): void {
    this.generation += 1
    for (const run of this.settling) run.abort.abort()
    for (const pending of this.admitting.values()) pending.abort.abort()
    for (const run of this.runs.values()) run.abort.abort()
    for (const relay of this.unprompted.values()) relay.abort.abort()
    this.runs.clear()
    this.unprompted.clear()
  }

  /**
   * Finds runs T3 started without a Threa message, as when background agents finish or a message is queued in T3
   * itself, and posts each one's reply to its stream once it ends.
   */
  async watch(): Promise<void> {
    if (this.watching) return
    this.watching = true
    const generation = this.generation
    try {
      for (const [streamId, threadId] of Object.entries(this.state.threads)) {
        if (this.unprompted.has(threadId) || this.hasOpenTurns(streamId) || this.attaching.has(streamId)) continue
        let runs: string[]
        let latest: string | null
        try {
          if (await this.isEncrypted(streamId)) continue
          ;({ runs, latest } = await this.unaccountedRuns(threadId))
          this.watchErrors.delete(threadId)
        } catch (error) {
          if (this.forgetIfGone(error, streamId, threadId)) continue
          const text = errorText(error)
          if (this.watchErrors.get(threadId) !== text)
            this.log(`watching ${streamId} (thread ${threadId}) failed: ${text}`)
          this.watchErrors.set(threadId, text)
          continue
        }
        if (this.generation !== generation) return
        if (this.hasOpenTurns(streamId) || this.attaching.has(streamId) || this.threadFor(streamId) !== threadId)
          continue
        if (runs.length > 0) this.relayUnaccounted(streamId, threadId, runs)
        else if (latest && ![...this.settling].some((run) => run.threadId === threadId)) {
          if (this.state.delivered?.[threadId] === latest) this.undelivered.delete(threadId)
          else if (!this.undelivered.has(threadId)) this.markDelivered(threadId, latest)
        }
      }
    } finally {
      this.watching = false
    }
  }

  async attach(streamId: string): Promise<string> {
    const existing = this.attaching.get(streamId)
    if (existing) return existing
    const pending = this.attachLive(streamId).finally(() => this.attaching.delete(streamId))
    this.attaching.set(streamId, pending)
    return pending
  }

  private async attachLive(streamId: string): Promise<string> {
    if (this.hasOpenTurns(streamId)) return "Already following T3 Code here."
    const following = this.unprompted.get(this.threadFor(streamId) ?? "")
    if (following) {
      await following.ready.promise
      return "Already following T3 Code here."
    }
    const threadId = this.threadFor(streamId)
    if (!threadId) return "No T3 Code thread to attach to."
    if (await this.isEncrypted(streamId)) throw new Error("Attaching is unsupported for encrypted scratchpads.")
    const generation = this.generation
    await this.unaccountedRuns(threadId)
    const { thread, recentRuns } = await this.client.call("t3_thread_read", {
      threadId,
      limit: 1,
      runLimit: RECENT_RUNS_LIMIT,
    })
    const candidates = [
      ...new Set([
        thread.activeRunId,
        ...recentRuns
          .filter((run) => !TERMINAL_RUN_STATUSES.has(run.status))
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((run) => run.runId),
        ...(thread.status === "waiting" ? [thread.latestRunId] : []),
      ]),
    ].filter((id): id is string => id !== null)
    if (!candidates.length) return "No active, queued, or waiting T3 Code run to attach to."
    if (generation !== this.generation || this.threadFor(streamId) !== threadId)
      return "The T3 Code link changed; try again."
    if (this.hasOpenTurns(streamId)) return "Already following T3 Code here."
    const concurrent = this.unprompted.get(this.threadFor(streamId) ?? "")
    if (concurrent) {
      await concurrent.ready.promise
      return "Already following T3 Code here."
    }
    this.account(threadId, candidates)
    const relay = this.relay(streamId, threadId, candidates)
    await relay?.ready.promise
    return "Following the existing T3 Code run."
  }

  private async isEncrypted(streamId: string): Promise<boolean> {
    let encrypted = this.encrypted.get(streamId)
    if (encrypted === undefined) {
      encrypted = await this.session.isEncrypted(streamId)
      this.encrypted.set(streamId, encrypted)
    }
    return encrypted
  }

  /** Marks runs accounted for and returns the ones that weren't. */
  private account(threadId: string, runIds: Iterable<string>): string[] {
    const accounted = this.accounted.get(threadId) ?? new Set<string>()
    this.accounted.set(threadId, accounted)
    const fresh = [...runIds].filter((runId) => !accounted.has(runId))
    for (const runId of fresh) accounted.add(runId)
    return fresh
  }

  private isAccounted(threadId: string, runId: string): boolean {
    return this.accounted.get(threadId)?.has(runId) === true || this.turnOwns(threadId, runId)
  }

  /** A thread's read may pass an item no unaccounted run owns, since only a relay of that run still needs it. */
  private passable(threadId: string, item: ThreadItem): boolean {
    return item.runId === null || item.visibility !== "local" || this.isAccounted(threadId, item.runId)
  }

  /**
   * Records that `runId`'s outcome, and every earlier run's, reached Threa, so a restart posts only the runs after it.
   * Skipped once no stream links the thread.
   */
  private markDelivered(threadId: string, runId: string, covered: Iterable<string> = [runId]): void {
    if (this.state.delivered?.[threadId] === runId) return
    if (!Object.values(this.state.threads).includes(threadId)) return
    this.saveState({
      ...this.state,
      ...this.withoutOwed(threadId, covered),
      delivered: { ...this.state.delivered, [threadId]: runId },
      ...this.withoutAttachments(threadId, covered),
    })
  }

  /**
   * While a run is still owed, a later run that posts leaves the mark before the owed one, and every run its post
   * covered is recorded posted.
   */
  private recordPosted(threadId: string, runId: string, covered: Iterable<string>): void {
    if (!this.undelivered.has(threadId)) return this.markDelivered(threadId, runId, covered)
    this.markPosted(threadId, covered)
  }

  private withoutOwed(threadId: string, runIds: Iterable<string>): Pick<ThreadState, "owed"> {
    const covered = new Set(runIds)
    const owed = { ...this.state.owed }
    const remaining = (owed[threadId] ?? []).filter((id) => !covered.has(id))
    if (remaining.length) owed[threadId] = remaining
    else delete owed[threadId]
    return { owed: Object.keys(owed).length ? owed : undefined }
  }

  private withoutAttachments(threadId: string, runIds: Iterable<string>): Pick<ThreadState, "attachments"> {
    if (!this.state.attachments) return {}
    const covered = new Set(runIds)
    return {
      attachments: Object.fromEntries(
        Object.entries(this.state.attachments).flatMap(([id, requests]) => {
          const remaining =
            id === threadId
              ? Object.fromEntries(Object.entries(requests).filter(([run]) => !covered.has(run)))
              : requests
          return Object.keys(remaining).length ? [[id, remaining]] : []
        })
      ),
    }
  }

  private markPosted(threadId: string, runIds: Iterable<string>): void {
    const posted = this.state.posted?.[threadId] ?? []
    const added = [...runIds].filter((runId) => !posted.includes(runId))
    if (added.length === 0 || !Object.values(this.state.threads).includes(threadId)) return
    this.saveState({
      ...this.state,
      ...this.withoutOwed(threadId, runIds),
      posted: { ...this.state.posted, [threadId]: [...posted, ...added] },
      ...this.withoutAttachments(threadId, runIds),
    })
  }

  /**
   * Runs no turn or relay accounts for, oldest first. A first look accounts for runs through the delivered mark, so a
   * run that ended while the connector was down still posts; with no mark, only a run still going posts.
   */
  private async unaccountedRuns(threadId: string): Promise<{ runs: string[]; latest: string | null }> {
    const { items, thread, recentRuns } = await this.readActivity(threadId, this.cursors.get(threadId), 1)
    const latest = thread.latestRunId
    const runIds = new Set(
      items.flatMap((item) => (item.runId !== null && item.visibility === "local" ? [item.runId] : []))
    )
    if (thread.activeRunId) runIds.add(thread.activeRunId)
    const recent = [...recentRuns].sort((a, b) => a.ordinal - b.ordinal).map((run) => run.runId)
    for (const runId of recent) runIds.delete(runId)
    for (const runId of recent) runIds.add(runId)
    if (latest) runIds.add(latest)
    const ordered = [...runIds]
    const runStatuses = new Map(recentRuns.map((run) => [run.runId, run.status]))
    if (thread.activeRunId) runStatuses.set(thread.activeRunId, thread.status)
    const delivered = this.state.delivered?.[threadId]
    const activeHasItem = items.some((item) => item.visibility === "local" && item.runId === thread.activeRunId)
    if (
      !this.accounted.has(threadId) &&
      (delivered === undefined || !runIds.has(delivered) || (thread.activeRunId !== null && !activeHasItem))
    ) {
      for (const runId of ordered) {
        if (runStatuses.has(runId)) continue
        const result = await this.client.call("t3_thread_wait", { threadId, runId, timeoutMs: 1 })
        runStatuses.set(runId, result.runId === runId ? result.status : "completed")
        if (result.runId !== null && result.runId !== runId) {
          runStatuses.set(result.runId, result.status)
          if (!runIds.has(result.runId)) {
            runIds.add(result.runId)
            ordered.push(result.runId)
          }
        }
      }
    }
    if (thread.activeRunId) {
      const activeIndex = ordered.indexOf(thread.activeRunId)
      const queuedIndex = ordered.findIndex((runId) => runStatuses.get(runId) === "queued")
      if (queuedIndex !== -1 && queuedIndex < activeIndex) {
        ordered.splice(activeIndex, 1)
        ordered.splice(queuedIndex, 0, thread.activeRunId)
      }
    }
    if (!this.accounted.has(threadId)) {
      const through = delivered === undefined ? -1 : ordered.indexOf(delivered)
      if (delivered !== undefined && through === -1)
        this.log(`thread ${threadId} no longer lists delivered run ${delivered}; only a run still going will post`)
      const going = ordered.filter((runId) => GOING_RUN_STATUSES.has(runStatuses.get(runId) ?? "idle"))
      const after = ordered.slice(through + 1)
      const recorded = this.state.posted?.[threadId] ?? []
      const posted = recorded.filter((runId) => after.includes(runId))
      if (posted.length !== recorded.length)
        this.saveState({ ...this.state, posted: { ...this.state.posted, [threadId]: posted } })
      const retainedOwed = (this.state.owed?.[threadId] ?? []).filter((id) => runIds.has(id) && !posted.includes(id))
      if (retainedOwed.length !== (this.state.owed?.[threadId]?.length ?? 0))
        this.saveState({ ...this.state, owed: { ...this.state.owed, [threadId]: retainedOwed } })
      if (retainedOwed.some((id) => ordered.indexOf(id) <= through)) this.undelivered.add(threadId)
      const owed = [
        ...new Set([...retainedOwed, ...(through === -1 ? going : after.filter((runId) => !posted.includes(runId)))]),
      ]
      const postedItems = new Set(items.map((item) => item.itemId))
      for (const runId of owed) this.cutOff.set(runId, postedItems)
      this.account(
        threadId,
        ordered.filter((runId) => !owed.includes(runId))
      )
    }
    let cursor: ActivityCursor | undefined
    for (const item of items) {
      if (!this.passable(threadId, item)) break
      cursor = { itemId: item.itemId }
    }
    this.advanceCursor(threadId, cursor)
    return { runs: ordered.filter((runId) => !this.isAccounted(threadId, runId)), latest }
  }

  /** Posts the replies of runs T3 started by itself, in order, after the ones already being relayed. */
  private relayUnaccounted(streamId: string, threadId: string, runIds: string[]): void {
    const fresh = this.account(threadId, runIds)
    const relay = this.unprompted.get(threadId)
    if (relay) relay.queue.push(...fresh)
    else this.relay(streamId, threadId, fresh)
  }

  private relay(
    streamId: string,
    threadId: string,
    runIds: string[],
    from = this.cursors.get(threadId)
  ): Relay | undefined {
    const [runId, ...queue] = runIds
    if (!runId) return
    const relay: Relay = {
      ready: Promise.withResolvers<void>(),
      runId,
      queue,
      from,
      abort: new AbortController(),
      read: { threadId, trace: this.traceFor(runId, this.options.traceMode), cursor: from },
    }
    this.unprompted.set(threadId, relay)
    void relay.ready.promise.catch(() => undefined)
    void this.relayRuns(streamId, relay)
      .catch((error) => {
        relay.ready.reject(error)
        this.undelivered.add(threadId)
        this.log(`run ${relay.runId} relay failed: ${errorText(error)}`)
      })
      .finally(() => this.release(relay))
    return relay
  }

  private traceFor(runId: string, mode: RunTraceMode): RunTrace {
    const postedItems = this.cutOff.get(runId)
    this.cutOff.delete(runId)
    return new RunTrace(runId, mode, postedItems)
  }

  private relaying(threadId: string, runId: string): boolean {
    const relay = this.unprompted.get(threadId)
    return relay !== undefined && (relay.runId === runId || relay.queue.includes(runId))
  }

  private release(relay: Relay): void {
    const threadId = relay.read.threadId
    if (this.unprompted.get(threadId) !== relay) return
    const unfinished = this.state.owed?.[threadId]?.includes(relay.runId) ? relay.read.trace.runIds : []
    for (const runId of [...unfinished, ...relay.queue]) this.accounted.get(threadId)?.delete(runId)
    this.unprompted.delete(threadId)
  }

  private async relayRuns(streamId: string, relay: Relay): Promise<void> {
    for (;;) {
      this.log(`run ${relay.runId} started in T3 Code; posting its reply to ${streamId}`)
      await this.observeRuntime(streamId, relay)
      if (relay.abort.signal.aborted) return
      this.recordPosted(relay.read.threadId, relay.runId, relay.read.trace.runIds)
      const next = relay.queue.shift()
      if (!next) return this.release(relay)
      relay.runId = next
      relay.read = {
        threadId: relay.read.threadId,
        trace: this.traceFor(next, this.options.traceMode),
        cursor: relay.from,
      }
    }
  }

  private async observeRuntime(streamId: string, relay: Relay, reopened = false): Promise<void> {
    const threadId = relay.read.threadId
    const runId = relay.runId
    const requestId = this.state.attachments?.[threadId]?.[runId] ?? randomUUID()
    this.saveState({
      ...this.state,
      attachments: {
        ...this.state.attachments,
        [threadId]: { ...this.state.attachments?.[threadId], [runId]: requestId },
      },
      owed: {
        ...this.state.owed,
        [threadId]: [...new Set([...(this.state.owed?.[threadId] ?? []), runId, ...relay.queue])],
      },
    })
    const claim = await this.session.adoptRuntimeRun({
      responseStreamId: streamId,
      externalRunId: runId,
      attachmentRequestId: requestId,
    })
    if (relay.abort.signal.aborted) {
      if (claim.status === "claimed")
        await this.session.endTurn(claim.invocationId, NO_RESPONSE_SENTINEL).catch(() => undefined)
      relay.ready.reject(new Error("The T3 Code observation was closed."))
      return
    }
    if (claim.status !== "claimed") {
      const snapshot = await this.client.call("t3_thread_wait", { threadId, runId, timeoutMs: 1 })
      if (!TERMINAL_RUN_STATUSES.has(snapshot.status) && reopened)
        throw new Error("The replacement attachment is already closed while T3 Code is still running.")
      if (!TERMINAL_RUN_STATUSES.has(snapshot.status)) {
        this.saveState({
          ...this.state,
          attachments: {
            ...this.state.attachments,
            [threadId]: { ...this.state.attachments?.[threadId], [runId]: randomUUID() },
          },
        })
        return this.observeRuntime(streamId, relay, true)
      }
      if (relay.queue.length === 0)
        relay.ready.reject(new Error("The attachment is already closed; no live T3 Code run remains."))
      return
    }
    relay.ready.resolve()
    const abort = new AbortController()
    const stop = () => abort.abort()
    relay.abort.signal.addEventListener("abort", stop, { once: true })
    claim.signal.addEventListener("abort", stop, { once: true })
    if (claim.signal.aborted) abort.abort()
    const run: OpenRun = {
      ...relay.read,
      runId,
      streamId,
      abort,
      runtimeOrigin: true,
      steers: new Set(),
      asked: new Set(),
      before: new Set(this.state.delivered?.[threadId] ? [this.state.delivered[threadId]!] : []),
    }
    this.runs.set(claim.invocationId, run)
    try {
      await this.follow(claim.invocationId, run)
      relay.runId = run.runId
      relay.queue = relay.queue.filter((id) => !run.trace.runIds.has(id))
    } finally {
      if (abort.signal.aborted && !claim.signal.aborted)
        await this.session.endTurn(claim.invocationId, NO_RESPONSE_SENTINEL).catch(() => undefined)
      relay.abort.signal.removeEventListener("abort", stop)
      claim.signal.removeEventListener("abort", stop)
      if (!run.delivered) relay.abort.abort()
    }
  }

  async deliverTurn(turn: DeliveredTurn): Promise<void> {
    const generation = this.generation
    const admission = new AbortController()
    this.admitting.set(turn.invocationId, { abort: admission, streamId: turn.streamId })
    let started: { threadId: string; runId: string }
    let stale: string[] = []
    let ahead: string[] = []
    this.encrypted.set(turn.streamId, turn.sealed)
    try {
      const existing = this.threadFor(turn.streamId)
      if (existing) {
        const [pending, unaccounted] = await Promise.all([
          this.client.call("t3_pending_request", { action: "list", threadId: existing }),
          this.unaccountedRuns(existing),
        ]).catch((error) => this.unlessGone(error, turn.streamId, existing))
        stale = pending.requestIds
        ahead = unaccounted.runs
      }
      started = await this.admit(turn)
    } finally {
      this.admitting.delete(turn.invocationId)
    }
    const { threadId, runId } = started
    const aborted = admission.signal.aborted
    if (aborted) this.stopRun(threadId, runId)
    this.account(threadId, [runId])
    if (this.generation !== generation) return
    const relay = this.unprompted.get(threadId)
    const takenOver = !aborted && relay?.runId === runId ? relay : undefined
    if (relay) relay.queue = relay.queue.filter((queued) => queued !== runId)
    if (takenOver) {
      takenOver.abort.abort()
      this.unprompted.delete(threadId)
      if (!turn.sealed) this.relay(turn.streamId, threadId, takenOver.queue, takenOver.from)
    }
    if (turn.sealed) {
      this.account(threadId, ahead)
      for (const runId of ahead) this.cutOff.delete(runId)
    } else this.relayUnaccounted(turn.streamId, threadId, ahead)
    if (aborted) return
    const aheadRelay = takenOver ? undefined : this.unprompted.get(threadId)
    const mark = this.state.delivered?.[threadId]
    const settling = [...this.settling].filter((open) => open.threadId === threadId)
    const mode: RunTraceMode = turn.sealed && this.options.sealedFullTrace ? "full" : this.options.traceMode
    let resumed: { cursor?: ActivityCursor } = {}
    if (takenOver) resumed = { cursor: takenOver.read.cursor }
    else if (this.cursors.has(started.threadId)) resumed = { cursor: this.cursors.get(started.threadId)! }
    const run: OpenRun = {
      ...started,
      streamId: turn.streamId,
      trace: takenOver?.read.trace ?? this.traceFor(started.runId, mode),
      abort: new AbortController(),
      steers: new Set(),
      asked: new Set(stale),
      before: new Set([
        ...(mark ? [mark] : []),
        ...ahead,
        ...(aheadRelay ? [aheadRelay.runId, ...aheadRelay.queue] : []),
        ...settling.flatMap((open) => [...open.trace.runIds]),
      ]),
      aheadRelay,
      ...resumed,
    }
    this.runs.set(turn.invocationId, run)
    void this.follow(turn.invocationId, run).catch((error) => {
      this.log(`run ${run.runId} follow failed: ${errorText(error)}`)
      this.stopChain(run)
      void this.session.failTurn(turn.invocationId, errorText(error)).catch(() => undefined)
    })
  }

  /**
   * A stream with a thread sends to it; a spawned thread launches its own; a thread under the scratchpad forks the
   * scratchpad's thread so it starts with its context; anything else launches.
   */
  private async admit(turn: DeliveredTurn): Promise<{ threadId: string; runId: string }> {
    const existing = this.threadFor(turn.streamId)
    if (existing) return this.send(existing, turn).catch((error) => this.unlessGone(error, turn.streamId, existing))
    const spawn = this.pendingSpawn(turn)
    if (spawn) return this.launch(turn, spawn.title, spawn.model ?? this.state.model)
    const root = this.session.rootStreamId
    const rootThread = root ? this.threadFor(root) : undefined
    if (rootThread && turn.streamId !== root && turn.rootStreamId === root) {
      const fork = await this.client
        .call("t3_thread_transfer", {
          action: "fork",
          threadId: rootThread,
          sourcePoint: { type: "latest_stable" },
          title: titleFor(turn.messageText),
        })
        .catch((error) => this.unlessGone(error, turn.rootStreamId, rootThread))
      this.saveState({ ...this.state, threads: { ...this.state.threads, [turn.streamId]: fork.targetThreadId } })
      return this.send(fork.targetThreadId, turn)
    }
    return this.launch(turn, titleFor(turn.messageText), this.state.model)
  }

  /**
   * The spawn the turn's stream launches with. Its first turn moves it from the `/spawn` message to the stream, so a
   * first launch that fails still launches fresh on the stream's next turn.
   */
  private pendingSpawn(turn: DeliveredTurn): PendingSpawn | undefined {
    const { [turn.sourceMessageId]: anchored, ...spawns } = this.state.spawns ?? {}
    if (!anchored) return spawns[turn.streamId]
    this.saveState({ ...this.state, spawns: { ...spawns, [turn.streamId]: anchored } })
    return anchored
  }

  private requireLaunchModel(model: ModelSelection | undefined): void {
    if (this.options.projectId === undefined && !model) {
      throw new Error("T3 Code needs a model for new threads: pick one with /model.")
    }
  }

  private async launch(
    turn: DeliveredTurn,
    title: string,
    model: ModelSelection | undefined
  ): Promise<{ threadId: string; runId: string }> {
    this.requireLaunchModel(model)
    const { projectId } = this.options
    const place = projectId === undefined ? { scratch: true } : { projectId, ...(await this.workspaceFor()) }
    const images = await this.uploadImages(turn.attachments)
    const launched = await this.client.call("t3_thread_launch", {
      title,
      message: `${PREAMBLE}\n\n${turn.content}`,
      runtimeMode: this.options.access,
      ...place,
      ...(model ? { modelSelection: model } : {}),
      ...(images.length ? { attachments: images } : {}),
    })
    const threads = { ...this.state.threads, [turn.streamId]: launched.threadId }
    if (this.state.spawns?.[turn.streamId]) {
      const { [turn.streamId]: _launched, ...spawns } = this.state.spawns
      this.saveState({ ...this.state, threads, spawns })
    } else this.saveState({ ...this.state, threads })
    if (!launched.runId) throw new Error("T3 Code created the thread but started no run.")
    return { threadId: launched.threadId, runId: launched.runId }
  }

  /** A project thread gets a T3-made worktree when the environment's default for new threads says so. */
  private async workspaceFor(): Promise<Pick<T3Tools["t3_thread_launch"]["args"], "workspaceStrategy">> {
    const { preferences } = await this.client.call("t3_environment_read", {})
    if (preferences.defaultThreadEnvMode !== "worktree") return {}
    return {
      workspaceStrategy: {
        type: "worktree",
        baseRef: "HEAD",
        startFromOrigin: preferences.newWorktreesStartFromOrigin,
      },
    }
  }

  /** Images go through T3's attachment send, which has no queue mode or retry key: it steers a steerable run, else starts one. */
  private async send(threadId: string, turn: DeliveredTurn): Promise<{ threadId: string; runId: string }> {
    const images = await this.uploadImages(turn.attachments)
    if (images.length) {
      const sent = await this.client.call("t3_thread_send_attachments", {
        threadId,
        message: `${PREAMBLE}\n\n${turn.content}`,
        attachments: images,
      })
      return { threadId, runId: sent.runId }
    }
    const sent = await this.client.call("t3_thread_send", {
      threadId,
      message: `${PREAMBLE}\n\n${turn.content}`,
      mode: "queue",
      clientRequestId: turn.invocationId,
    })
    return { threadId, runId: sent.runId }
  }

  /** Only the sent messages' images; context messages' images went with their own turn. The manifest still lists every file by path. */
  private async uploadImages(attachments: DownloadedAttachment[]): Promise<ImageAttachment[]> {
    const uploaded: ImageAttachment[] = []
    const seen = new Set<string>()
    for (const { attachment, localPath, isSource } of attachments) {
      if (!isSource || !IMAGE_MIME_TYPES.has(attachment.mimeType) || seen.has(attachment.id)) continue
      seen.add(attachment.id)
      const skipped =
        uploaded.length === MAX_IMAGES_PER_MESSAGE
          ? `T3 takes ${MAX_IMAGES_PER_MESSAGE} per message`
          : imageSizeProblem((await stat(localPath)).size)
      if (skipped) {
        this.log(`${attachment.filename} reaches T3 only by path: ${skipped}`)
        continue
      }
      const bytes = await readFile(localPath)
      const upload = {
        type: "image" as const,
        name: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: bytes.byteLength,
      }
      const prepared = await this.client.call("t3_attachment_prepare_upload", { upload })
      await this.client.upload(prepared.relativeUrl, bytes)
      uploaded.push({ ...upload, id: prepared.attachmentId })
    }
    return uploaded
  }

  /** A thread deleted in T3 is forgotten, so the stream's next message launches a new one instead of failing forever. */
  private unlessGone(error: unknown, streamId: string, threadId: string): never {
    if (!this.forgetIfGone(error, streamId, threadId)) throw error
    throw new Error(`T3 Code thread \`${threadId}\` is gone; the next message starts a new one.`)
  }

  private forgetIfGone(error: unknown, streamId: string, threadId: string): boolean {
    if (!(error instanceof T3ToolError) || error.code !== "thread_not_found") return false
    if (this.threadFor(streamId) === threadId) this.forgetThread(streamId)
    return true
  }

  private turnOwns(threadId: string, runId: string): boolean {
    return [...this.runs.values()].some((run) => run.threadId === threadId && run.trace.runIds.has(runId))
  }

  private turnOwnsOther(run: OpenRun, runId: string): boolean {
    return [...this.runs.values()].some(
      (other) => other !== run && other.threadId === run.threadId && other.trace.runIds.has(runId)
    )
  }

  private stopRun(threadId: string, runId: string): void {
    void this.client.call("t3_thread_interrupt", { threadId, runId, reason: "Stopped from Threa" }).catch((error) => {
      this.log(`run ${runId} stop failed: ${errorText(error)}`)
    })
  }

  /** A steer T3 queued as its own run is still part of the turn, and interrupting a finished run is a no-op. */
  private stopChain(run: OpenRun): void {
    for (const runId of run.trace.runIds) this.stopRun(run.threadId, runId)
  }

  private async follow(invocationId: string, run: OpenRun): Promise<void> {
    this.settling.add(run)
    try {
      await this.followToReply(invocationId, run)
    } finally {
      this.settling.delete(run)
    }
  }

  private async followToReply(invocationId: string, run: OpenRun): Promise<void> {
    const { trace } = run
    const batcher = new StepBatcher(invocationId, this.session)
    const { signal } = run.abort
    let status: RunStatus | "idle" | undefined
    let failures = 0
    let cardWaits = 0
    let progressState: string | undefined
    try {
      while (!signal.aborted && !run.unanswered) {
        try {
          const waitedOn = run.runId
          const waited = await this.client.call("t3_thread_wait", {
            threadId: run.threadId,
            runId: waitedOn,
            timeoutMs: WAIT_TIMEOUT_MS,
          })
          if (signal.aborted) break
          if (waited.runId && waited.runId !== waitedOn) {
            if (run.runtimeOrigin && this.turnOwnsOther(run, waited.runId)) {
              run.abort.abort()
              break
            }
            if (run.runId === waitedOn) adopt(run, waited.runId)
            else run.trace.runIds.add(waited.runId)
          }
          let progress = RUN_STATE_TEXT[waited.status]
          if (waited.status === "queued" && run.asked.size > 0) {
            const pending = await this.client.call("t3_pending_request", { action: "list", threadId: run.threadId })
            if (pending.requestIds.some((id) => run.asked.has(id)))
              progress = "Queued in T3 Code. Answer the earlier run's pending question in T3 Code to continue."
          }
          if (waited.status === "running" && progressState) progress = T3CODE_RUNTIME.busyStatusText
          if (progress && progress !== progressState) {
            await batcher.addNow({ stepType: "thinking", content: progress }, progress)
            progressState = progress
          }
          await this.drain(run, (frame) =>
            frame.phase === "started"
              ? void batcher.addNow(frame, trace.statusText)
              : batcher.add(frame, trace.statusText)
          )
          await this.reactToFinished(run)
          await this.postUpdates(run, async (item, text) => {
            if (signal.aborted) return
            if (run.runtimeOrigin) {
              try {
                await this.session.postToInvocation(invocationId, {
                  content: text,
                  clientMessageId: updateClientMessageId(item.itemId),
                })
              } catch (error) {
                if (!isTerminalPostError(error)) throw error
                this.log(`t3upd-${item.itemId} not posted to ${run.streamId}: ${errorText(error)}`)
              }
              return
            }
            const result = await this.session.sendInterim(invocationId, text)
            if (result.ok) return
            if (result.retryable) throw new Error(`update not posted: ${result.message}`)
            this.log(`run ${run.runId} update not posted: ${result.message}`)
          })
          if (trace.waits.size > 0) this.session.keepAlive(run.streamId)
          await this.withdrawAnsweredCard(run)
          if ((trace.questions.size > 0 || (run.runtimeOrigin && waited.status === "waiting")) && !run.asking)
            this.askQuestions(invocationId, run)
          failures = 0
          status = waited.status
          if (TERMINAL_RUN_STATUSES.has(status) && run.runId === waitedOn) {
            if (run.steers.size > 0) {
              await Promise.allSettled(run.steers)
              continue
            }
            if (run.asking) {
              run.endedAsking = true
              const wait = Math.min(WAIT_TIMEOUT_MS * 2 ** cardWaits++, MAX_CARD_WAIT_MS)
              await Promise.race([run.asking.done, this.sleep(wait)])
              if (run.asking || run.unanswered || signal.aborted) continue
            }
            const next = run.answerRunId ?? (run.endedAsking ? await this.latestRunId(run.threadId) : undefined)
            if (!next || next === run.runId) break
            run.endedAsking = false
            run.answerRunId = undefined
            cardWaits = 0
            adopt(run, next)
          }
        } catch (error) {
          if (signal.aborted) break
          failures += 1
          if (error instanceof T3ToolError) this.unlessGone(error, run.streamId, run.threadId)
          if (error instanceof T3AuthError) throw error
          if (failures >= MAX_CONSECUTIVE_POLL_FAILURES) throw error
          this.log(`run ${run.runId} poll failed (${failures}): ${errorText(error)}`)
          await this.sleep(WAIT_TIMEOUT_MS)
        }
      }
    } finally {
      run.asking?.abort.abort()
      if (this.runs.get(invocationId) === run) this.runs.delete(invocationId)
      if (!run.runtimeOrigin || !signal.aborted) this.account(run.threadId, run.trace.runIds)
      if (!signal.aborted) await batcher.flush()
      this.advanceCursor(run.threadId, run.cursor)
    }
    if (signal.aborted) return
    if (run.unanswered) {
      if (!run.runtimeOrigin) this.stopChain(run)
      await this.session.failTurn(invocationId, run.unanswered)
      return
    }
    this.saveState({
      ...this.state,
      owed: {
        ...this.state.owed,
        [run.threadId]: [...new Set([...(this.state.owed?.[run.threadId] ?? []), ...run.trace.runIds])],
      },
    })
    if (!(await this.settle(invocationId, run, status!))) {
      this.undelivered.add(run.threadId)
      return
    }
    run.delivered = true
    const mark = this.state.delivered?.[run.threadId]
    if (run.aheadRelay && this.unprompted.get(run.threadId) === run.aheadRelay)
      return this.markPosted(run.threadId, run.trace.runIds)
    if (mark && !run.before.has(mark) && !run.trace.runIds.has(mark)) {
      this.saveState({ ...this.state, ...this.withoutOwed(run.threadId, run.trace.runIds) })
      return
    }
    this.recordPosted(run.threadId, run.runId, run.trace.runIds)
  }

  /** A card whose request left T3's pending list was answered in T3 itself, so it comes down. */
  private async withdrawAnsweredCard(run: OpenRun): Promise<void> {
    const requestId = run.asking?.requestId
    if (!requestId) return
    const { requestIds } = await this.client.call("t3_pending_request", { action: "list", threadId: run.threadId })
    const asking = run.asking
    if (requestIds.includes(requestId) || asking?.requestId !== requestId) return
    asking.abort.abort()
    await asking.done
  }

  /**
   * Put each question T3 is waiting on to the user as a card, one at a time, and send the
   * answers back. Any question left without an answer ends the turn.
   */
  private askQuestions(invocationId: string, run: OpenRun): void {
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, run.abort.signal])
    const asking: NonNullable<OpenRun["asking"]> = { abort, done: Promise.resolve() }
    run.asking = asking
    asking.done = (async () => {
      try {
        const { requestIds } = await this.client.call("t3_pending_request", { action: "list", threadId: run.threadId })
        for (const requestId of requestIds) {
          if (run.asked.has(requestId)) continue
          asking.requestId = requestId
          const read = await this.whilePending(run, requestId, () =>
            this.client.call("t3_pending_request", { action: "read", threadId: run.threadId, requestId })
          )
          if (!read) continue
          const { questions } = read.result
          const answers: Record<string, string> = {}
          for (const [index, question] of questions.entries()) {
            const skippable =
              Object.keys(answers).length > 0 || questions.slice(index + 1).some((later) => later.required !== false)
            const card = questionCard(question, { skippable })
            for (;;) {
              if (signal.aborted) return
              const typed = Promise.withResolvers<CardAnswer>()
              const withdraw = new AbortController()
              if (card.input.allowNote) {
                asking.answerTyped = (text) => {
                  if (!text.trim()) return false
                  asking.answerTyped = undefined
                  typed.resolve({ kind: "answered", text: text.trim() })
                  withdraw.abort()
                  return true
                }
              }
              const decided = this.session
                .requestDecision(
                  { ...card.input, streamId: run.streamId, invocationId, externalRef: requestId },
                  { signal: AbortSignal.any([signal, withdraw.signal]) }
                )
                .then((outcome) => card.answerFor(outcome))
              const answer = await Promise.race([decided, typed.promise]).finally(() => {
                asking.answerTyped = undefined
              })
              if (answer.kind === "blank") continue
              if (answer.kind === "unanswered") {
                run.unanswered = UNANSWERED_MESSAGE
                return
              }
              if (answer.kind === "answered") answers[question.id] = answer.text
              break
            }
          }
          const before = await this.latestRunId(run.threadId)
          const sent = await this.whilePending(run, requestId, () =>
            this.client.call("t3_pending_request", { action: "respond", threadId: run.threadId, requestId, answers })
          )
          run.asked.add(requestId)
          if (!sent) continue
          const after = await this.latestRunId(run.threadId)
          if (after && after !== before) {
            run.answerRunId = after
            run.trace.runIds.add(after)
          }
        }
      } catch (error) {
        if (signal.aborted) return
        run.unanswered =
          error instanceof DecisionAbandonedError
            ? UNANSWERED_MESSAGE
            : `T3 Code's question couldn't be answered from Threa: ${errorText(error)}`
      } finally {
        if (run.asking === asking) run.asking = undefined
      }
    })()
  }

  /** A call on a request that fails because the request was answered or dismissed in T3 meanwhile gives undefined. */
  private async whilePending<T>(
    run: OpenRun,
    requestId: string,
    call: () => Promise<T>
  ): Promise<{ result: T } | undefined> {
    try {
      return { result: await call() }
    } catch (error) {
      const { requestIds } = await this.client.call("t3_pending_request", { action: "list", threadId: run.threadId })
      if (requestIds.includes(requestId)) throw error
      return undefined
    }
  }

  private async latestRunId(threadId: string): Promise<string | undefined> {
    const { thread } = await this.client.call("t3_thread_read", { threadId, limit: 1 })
    return thread.latestRunId ?? undefined
  }

  /** Read the thread's activity past the run's cursor; the cursor stops at the run's first unsettled item. */
  private async drain(
    run: Pick<OpenRun, "threadId" | "trace" | "cursor">,
    emit: (frame: StepFrame) => void
  ): Promise<void> {
    const { trace } = run
    let page = await this.readActivity(run.threadId, run.cursor, MAX_CHARS_PER_ITEM)
    if (trace.held) {
      const heldId = trace.held.itemId
      if (run.cursor && !page.items.some((item) => item.itemId === heldId))
        page = await this.readActivity(run.threadId, undefined, MAX_CHARS_PER_ITEM)
      trace.held = page.items.find((item) => item.itemId === heldId)
    }
    this.noteModel(page.thread)
    let advancing = true
    for (const item of page.items) {
      for (const frame of trace.observe(item)) emit(frame)
      if (trace.owns(item) ? OPEN_ITEM_STATUSES.has(item.status ?? "") : !this.passable(run.threadId, item)) {
        advancing = false
      }
      if (advancing) run.cursor = { itemId: item.itemId }
    }
  }

  private async readActivity(threadId: string, cursor: ActivityCursor | undefined, maxCharsPerItem: number) {
    const items: ThreadItem[] = []
    let anchor = cursor
    let anchorPosition: number | undefined
    for (;;) {
      let position: number | undefined
      if (anchor) {
        const read = await this.client.call("t3_thread_read", { threadId, itemId: anchor.itemId, maxCharsPerItem: 1 })
        position = read.items.find((item) => item.itemId === anchor!.itemId)?.position
        if (anchorPosition !== undefined && position !== anchorPosition)
          throw new Error("T3 Code activity moved between pages; retrying from the saved item.")
        if (position === undefined && items.length > 0)
          throw new Error("T3 Code activity disappeared while reading; retrying from the saved item.")
      }
      const readPage = (maxChars: number) =>
        this.client.call("t3_thread_read", {
          threadId,
          view: "activity",
          limit: READ_PAGE_LIMIT,
          maxCharsPerItem: maxChars,
          runLimit: RECENT_RUNS_LIMIT,
          afterPosition: (position ?? 0) - 1,
        })
      let maxChars = maxCharsPerItem
      let page = await readPage(maxChars)
      const anchorFilledPage = () => position !== undefined && page.items.length === 1 && page.hasMore
      while (anchorFilledPage() && maxChars > 1) {
        maxChars = Math.floor(maxChars / 2)
        page = await readPage(maxChars)
      }
      if (anchorFilledPage()) throw new Error("T3 Code reports more activity but returns none past the saved item.")
      if (position !== undefined && (page.items[0]?.itemId !== anchor!.itemId || page.items[0]?.position !== position))
        throw new Error("T3 Code activity moved while reading; retrying from the saved item.")
      items.push(...(items.length === 0 || position === undefined ? page.items : page.items.slice(1)))
      if (!page.hasMore || page.nextPosition === null)
        return { items, thread: page.thread, recentRuns: page.recentRuns }
      const last = page.items.at(-1)!
      anchor = { itemId: last.itemId }
      anchorPosition = last.position
    }
  }

  private advanceCursor(threadId: string, cursor: ActivityCursor | undefined): void {
    if (cursor) this.cursors.set(threadId, cursor)
  }

  private async settle(invocationId: string, run: OpenRun, status: string): Promise<boolean> {
    const { trace } = run
    const droppedFromQueue = run.runtimeOrigin && status === "cancelled" && !trace.started
    let text: string | undefined
    for (let failures = 0; !run.abort.signal.aborted; failures++) {
      try {
        if (status !== "completed" && !droppedFromQueue) {
          const reason =
            trace.lastError ??
            (status === "failed" ? "The T3 Code run failed." : `The T3 Code run was ${status.replace("_", " ")}.`)
          if (run.runtimeOrigin) {
            await this.session.postToInvocation(invocationId, {
              content: reason,
              clientMessageId: `t3run-${run.runId}`,
            })
            if (run.abort.signal.aborted) return false
          }
          if (!(await this.session.failTurn(invocationId, reason))) {
            this.log(`turn ${invocationId} was already closed; run ${run.runId} ${status}: ${reason}`)
          }
          return true
        }
        if (text === undefined) {
          const full = trace.held ? await this.fullText(run.threadId, trace.held) : ""
          await this.applyReactions(trace.held, full)
          text = withoutUpdatePrefix(full)
        }
        if (run.abort.signal.aborted) return false
        if (run.runtimeOrigin && text.trim() && !endsWithNoResponse(text)) {
          await this.session.postToInvocation(invocationId, { content: text, clientMessageId: `t3run-${run.runId}` })
          if (run.abort.signal.aborted) return false
        }
        const result = run.runtimeOrigin
          ? await this.session.endTurn(invocationId, NO_RESPONSE_SENTINEL)
          : await this.session.reply(invocationId, text)
        if (result.ok) return true
        this.log(`run ${run.runId} reply ${result.retryable ? "deferred" : "refused"}: ${result.message}`)
        if (!result.retryable) return true
      } catch (error) {
        this.log(`run ${run.runId} settlement failed (${failures + 1}): ${errorText(error)}`)
        if (error instanceof T3AuthError) return false
      }
      if (failures + 1 >= MAX_CONSECUTIVE_POLL_FAILURES) return false
      await this.sleep(WAIT_TIMEOUT_MS)
    }
    return false
  }

  private async replyText(threadId: string, item: ThreadItem): Promise<string> {
    return withoutUpdatePrefix(await this.fullText(threadId, item))
  }

  /** Reactions are best-effort: a failed one is logged and never fails the turn. */
  private async applyReactions(item: ThreadItem | undefined, text: string): Promise<void> {
    for (const reaction of parseReactDirectives(text).reactions) {
      try {
        await this.session.react(reaction)
      } catch (error) {
        this.log(`reaction ${reaction.emoji} from ${item?.itemId} not applied: ${errorText(error)}`)
      }
    }
  }

  /** Applies finished messages' reactions in the order the agent wrote them. The text is read in full, as a directive can sit past the page's cap. */
  private async reactToFinished(run: Pick<OpenRun, "threadId" | "trace">): Promise<void> {
    const { finished } = run.trace
    for (let item = finished.shift(); item; item = finished.shift()) {
      try {
        await this.applyReactions(item, await this.fullText(run.threadId, item))
      } catch (error) {
        this.log(`reactions from ${item.itemId} not read: ${errorText(error)}`)
      }
    }
  }

  /** A wait notice quotes what T3 asks, as its prompt or command, in a code block, where no link uploads and no mention notifies. */
  private async updateText(threadId: string, item: ThreadItem): Promise<string> {
    const notice = WAIT_NOTICES[item.type]
    if (!notice) return this.replyText(threadId, item)
    const detail = (await this.fullText(threadId, item)).trim()
    if (!detail) return notice
    return `${notice}\n\n\`\`\`\n${detail.replace(/^(?= {0,3}```|THREA_ATTACH:)/gm, "    ")}\n\`\`\``
  }

  private async postUpdates(
    run: Pick<OpenRun, "threadId" | "trace">,
    post: (item: ThreadItem, text: string) => Promise<void>
  ): Promise<void> {
    const { updates } = run.trace
    for (let item = updates.shift(); item; item = updates.shift()) {
      try {
        const text = await this.updateText(run.threadId, item)
        if (text) await post(item, text)
      } catch (error) {
        updates.unshift(item)
        throw error
      }
    }
  }

  /** Activity reads cap each item's text; the reply continues from the offset until T3 has no more. */
  private async fullText(threadId: string, item: ThreadItem): Promise<string> {
    let text = item.text ?? ""
    let offset = item.nextTextOffset
    while (offset != null) {
      const page = await this.client.call("t3_thread_read", {
        threadId,
        itemId: item.itemId,
        textOffset: offset,
        maxCharsPerItem: MAX_CHARS_PER_ITEM,
      })
      const next = page.items[0]
      if (!next) throw new Error(`T3 Code lost the reply's text at offset ${offset}.`)
      text += next.text ?? ""
      offset = next.nextTextOffset
    }
    return text
  }

  /** Written before memory changes, so a failed write leaves both unchanged. */
  private saveState(next: ThreadState): void {
    this.options.threadStore?.save(next)
    this.state = next
  }
}

function imageSizeProblem(size: number): string | undefined {
  if (size === 0) return "it is empty"
  if (size > MAX_IMAGE_BYTES) return "it is over 10 MiB"
  return undefined
}

function adopt(run: OpenRun, runId: string): void {
  run.runId = runId
  run.trace.runIds.add(runId)
}

function titleFor(text: string): string {
  const line = firstLine(text) || "Threa"
  return line.length <= 80 ? line : `${line.slice(0, 79)}…`
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
