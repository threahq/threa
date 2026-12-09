import { createHash } from "node:crypto"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import {
  ArchiveGraceController,
  BotKeyring,
  E2eKeyring,
  e2eKeyAccount,
  mintE2eKeyRecord,
  readLegacyBikFile,
  resolveKeyStore,
  FileKeyStore,
  WS_BACKSTOP_POLL_MS,
  BotRuntimeTransport,
  mintStreamKeyWraps,
  openSealedAck,
  openSealedDecisionNote,
  openSealedTurnContext,
  parseSealedAckContext,
  parseSealedTurnContext,
  scrubSealedError,
  sealDecision,
  sealReply,
  sealStep,
  hasReplyAttachments,
  uploadReplyAttachments,
  uploadSealedReplyAttachments,
  type BotDecisionPayload,
  type BotRuntimeHello,
  type CreateDecisionRequestBody,
  type DecisionOption,
  type DecisionRequest,
  type DelegationAvailableNudge,
  type SealingState,
  type InvocationInputUpdate,
  type ObservedClaimHandle,
  type SealedReplyBody,
  type StepFrame,
  reactionTurnPrompt,
} from "@threahq/bot-runtime-client"
import {
  downloadInboundAttachments,
  downloadSealedInboundAttachments,
  formatInboundAttachmentManifest,
  selectSealedInboundRefs,
  type DownloadedAttachment,
  type InboundAttachments,
} from "./attachments"
import { sanitizeId, type RemoteSessionConfig } from "./identity"
import {
  ThreaApiError,
  ThreaClient,
  type ClaimedInvocation,
  type RoutedInvocation,
  type AdoptRuntimeRunInput,
  type AdoptRuntimeRunResponse,
  type ExternalHistoryMessage,
  type RuntimeSessionLink,
} from "./client"
import { isNoResponse, withoutNoResponse } from "./no-response"
import { RouteRevokedError, TurnRoute, type CloseRequest, type PostIntent, type PreparedClose } from "./turn-route"

const MESSAGE_CAPABILITIES = ["active-scratchpad", "mentionable"] as const
const REACTION_CAPABILITY = "reaction"
const SEALED_HISTORY_ID_PREFIX = "sealed-"
export const QUEUED_MESSAGE_CAPABILITY = "queued-message"
export const SESSION_CONTROL_CAPABILITY = "session-control"
const ENQUEUE_COMMAND = "enqueue"
const FOLD_LIMIT = 10

const CLAIM_TTL_SECONDS = 120
const NO_SOCKET_POLL_CAP_MS = 2 * 60 * 1000
const CLAIM_RETRY_CAP_MS = 2 * 60 * 1000
const CONTROL_OPTIONS_RETRY_BASE_MS = 2_000
const CONTROL_OPTIONS_RETRY_CAP_MS = 5 * 60 * 1000
const CONTROL_OPTIONS_REFRESH_MS = 2 * 60 * 1000
export const RECONNECT_HANDOFF_FALLBACK_MS = 30_000
const MAX_CLAIMS_PER_DRAIN = 20
const MAX_EXCLUDED_RESPONSE_STREAMS = 32
const MAX_CONCURRENT_TURNS = MAX_EXCLUDED_RESPONSE_STREAMS - MAX_CLAIMS_PER_DRAIN
const MAX_STEP_FRAMES_PER_CALL = 50
const MAX_CONTEXT_MESSAGES = 12
const MAX_MESSAGE_CHARS = 2_000
const ATTACHMENT_SCAN_LIMIT = 30
export const COMPLETED_TURN_MEMORY = 64
const RETRYABLE_POST_STATUSES = new Set([408, 425, 429])

/** True for a Threa refusal that the same post would only meet again. */
export function isTerminalPostError(error: unknown): boolean {
  return (
    error instanceof ThreaApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    !RETRYABLE_POST_STATUSES.has(error.status)
  )
}

export interface ModelSuggestionInfo {
  value: string
  label?: string
  description?: string
}

/** A runtime this session can hand a `/spawn` off to; `description` is the resolved binary path. */
export interface SpawnRuntimeInfo {
  value: string
  label: string
  /** What `--thinking` accepts for THIS runtime, so a Claude desk can offer Pi's levels and back. */
  thinkingLevels: readonly string[]
  /** What `--model` accepts for THIS runtime, read from its own config on this machine. */
  models: readonly ModelSuggestionInfo[]
  description?: string
}

export interface DeliveredTurn {
  invocationId: string
  streamId: string
  /** The session's scratchpad, or a channel or DM root when the bot was mentioned there. */
  rootStreamId: string
  sourceMessageId: string
  content: string
  /** The source message's own text, without the id header, history or manifest that `content` adds. */
  messageText: string
  /** The files `content`'s attachment manifest lists, for a runtime that takes some of them natively. */
  attachments: DownloadedAttachment[]
  /** Everything recorded for a sealed turn is ciphertext to the server, so a tracer may record full detail. */
  sealed: boolean
}

export interface SessionControlInvocationContext {
  rootStreamId: string
  /** Where the command was typed and is answered: the root, or a thread under it. */
  streamId: string
  /** The message the command anchors its thread on. */
  sourceMessageId: string
}

/** The SDK actuates `stop` itself through `interrupt()`; every other advertised command goes to `runCommand`. */
export interface SessionControlActuator {
  /** Threa catalog names, e.g. "model", "thinking", "compact", "run", "reload", "stop". The SDK adds "enqueue" itself. */
  commands: readonly string[]
  modelSuggestions?: readonly ModelSuggestionInfo[]
  thinkingLevels?: readonly string[]
  spawnRuntimes?: readonly SpawnRuntimeInfo[]
  /** Where a `/spawn` naming no runtime lands, so the picker offers its models first. */
  spawnDefaultRuntime?: string
  /**
   * False = control lost (e.g. pane gone). A runtime declaring `maxConcurrentTurns > 1`
   * must interrupt only `streamId`'s turn; a serial runtime may ignore it.
   */
  interrupt(streamId?: string): boolean
  /**
   * Fold text into the running turn without interrupting it. Return true only when the
   * text joined the turn (the message then closes with it); false makes the message wait
   * for the stream's next turn; a throw fails it. Absent, every message waits. A runtime
   * declaring `maxConcurrentTurns > 1` must steer only `streamId`'s turn. `edit` marks a
   * correction to a message the turn already took; `answer` is the message's own text,
   * without the id header or attachment manifest, for answering an open question.
   */
  steer?(
    text: string,
    streamId: string,
    attachments: DownloadedAttachment[],
    options?: { edit?: boolean; answer?: string }
  ): Promise<boolean> | boolean
  /**
   * True while a provider quota hold is on and the in-flight turn will resume by itself:
   * nothing is steered in, and `/enqueue`d messages are not claimed until the hold ends
   * and their stream has no turn in flight.
   */
  isHeld?(): boolean
  /**
   * Load the arg pickers' options; reject on failure, which is logged and retried with
   * capped backoff. `start()` does not await it. After a success it reruns every few
   * minutes and presence republishes on change. A failed refresh must keep the last options.
   */
  loadOptions?(): Promise<void>
  runCommand(
    name: string,
    args: string,
    context: SessionControlInvocationContext
  ): Promise<{
    /** False closes the command as failed with `message` as the reason; nothing is posted. */
    ok: boolean
    /** What the command did ("Set the model to opus"), shown on the command's own entry, not in the stream. */
    summary?: string
    /** Reply markdown, for a result the user asked for (`/status`'s report) rather than an account of it. */
    message?: string
    afterAck?: () => unknown | Promise<unknown>
    /**
     * Hand the still-open command to another process, which closes it with this claim.
     * Nothing is posted and the SDK stops observing it once this returns; a throw fails it.
     */
    handoff?: (claim: HandedOffCommandClaim) => unknown | Promise<unknown>
    /**
     * Set when this session outlives the handoff (`/spawn` launches a second agent). Unset,
     * presence parks busy and claiming pauses until the process is gone.
     * `onHandoffReset` applies only to that parked path.
     */
    handoffKeepsSessionRunning?: boolean
    onHandoffReset?: () => unknown | Promise<unknown>
  }>
}

export interface HandedOffCommandClaim {
  workspaceId: string
  invocationId: string
  instanceId: string
  claimToken: string
}

/**
 * The SDK owns the session lifecycle (linking, claiming, steer/stop, presence, idle
 * timeouts, claim renewal, attachments) and calls the delegate only to deliver turns and,
 * optionally, drive the runtime.
 */
export interface RemoteSessionDelegate {
  /** Resolve once the turn is handed to the runtime, not when it is answered. */
  deliverTurn(turn: DeliveredTurn): Promise<void>
  /**
   * Runs on link create or resume (including an unarchive reattach), before the link is
   * committed locally or presence synced. A throw leaves the session unlinked until the
   * next poll; connecting and claiming continue meanwhile.
   */
  onLinked?(link: RuntimeSessionLink): Promise<void> | void
  /** Opt in to reaction invocations. Off by default so a fixed-command connector is never re-run by an emoji. */
  reactions?: boolean
  /** Present iff the connector can drive the runtime; gates advertising session control. */
  sessionControl?: SessionControlActuator
  /**
   * The scratchpad stayed archived through the restore grace window. Called after the SDK
   * has gone offline and failed its in-flight turns; may never return (a connector can
   * kill its own process here). Never fires when an unarchive reattaches within the window.
   */
  onArchived?: (payload: { rootStreamId: string }) => Promise<void> | void
  /**
   * Session create was refused because this identity's scratchpad is archived.
   * `rootStreamId` is set when the link was pinned via `expectedRootStreamId`. The SDK
   * retries every poll tick until the connector stops it.
   */
  onLinkRefusedArchived?: (payload: { rootStreamId?: string }) => Promise<void> | void
}

export interface ShutdownOptions {
  /** The host died under us (stdin closed and the parent is gone), as opposed to quitting and closing us on its way out. */
  hostGone?: boolean
}

export interface RuntimeDescriptor {
  /** Threa runtime kind, e.g. "claude-code-channel". */
  kind: string
  manifest?: BotRuntimeHello["manifest"]
  /** Presence status text while a turn is executing, e.g. "Working in Claude Code…". */
  busyStatusText: string
  /** Trace note recorded when a turn is handed to the runtime. */
  forwardedNote?: string
  /** Error recorded on in-flight turns when the session shuts down. */
  shutdownErrorMessage: string
  /**
   * Default 1: one turn at a time across the session. Above 1, at most one turn per
   * response stream, and the actuator must honour the `streamId` passed to
   * `interrupt`/`steer`. At most 12.
   */
  maxConcurrentTurns?: number
}

export interface SendResult {
  ok: boolean
  message: string
  /** Set when the failure leaves the request open so the caller may retry. */
  retryable?: boolean
  closedTurn?: true
}

export interface RemoteSessionStatusSnapshot {
  stopped: boolean
  linkGeneration: number
  linkState: "unlinked" | "linked" | "detached"
  rootStreamId?: string
  activeStreamId?: string
  socketConnected: boolean
  inflightCount: number
  activeTurnStreamId?: string
  /** Distinct response streams with an in-flight turn. */
  inflightStreamIds: string[]
  /** Decisions opened on the stream and still awaiting an answer. */
  pendingDecisionCount: number
}

type SessionControlCommand = { name: string; args: string }

/** Prefers the structured `metadata.command`; falls back to parsing a session-control invocation's `/name args` prompt. */
export function parseSessionControlCommand(invocation: ClaimedInvocation): SessionControlCommand | null {
  const meta = invocation.metadata?.command
  if (meta && typeof meta === "object") {
    const value = meta as Record<string, unknown>
    if (value.executionKind === "bot-runtime" && typeof value.name === "string") {
      return { name: value.name.toLowerCase(), args: typeof value.args === "string" ? value.args.trim() : "" }
    }
  }
  if (invocation.trigger !== SESSION_CONTROL_CAPABILITY) return null
  const match = invocation.promptMarkdown.trim().match(/^\/([\w-]+)(?:\s+([\s\S]*))?$/)
  if (!match) return null
  return { name: match[1]!.toLowerCase(), args: (match[2] ?? "").trim() }
}

export function isSessionControlInvocation(invocation: ClaimedInvocation): boolean {
  return invocation.trigger === SESSION_CONTROL_CAPABILITY && parseSessionControlCommand(invocation) !== null
}

/** The source message is the request; any hydrated history follows as compact context. */
export function formatInvocationContent(
  invocation: ClaimedInvocation,
  { messageIds = false }: { messageIds?: boolean } = {}
): string {
  const prompt = formatSourcePrompt(invocation, messageIds)
  const history = (invocation.context?.messages ?? [])
    .filter((message) => message.messageId !== invocation.sourceMessageId)
    .slice(-MAX_CONTEXT_MESSAGES)
    .map((message) => {
      const author = message.authorDisplayName?.trim() || message.role
      const content = message.contentMarkdown.trim().slice(0, MAX_MESSAGE_CHARS)
      const id = !messageIds || message.messageId.startsWith(SEALED_HISTORY_ID_PREFIX) ? "" : ` (${message.messageId})`
      return `- ${author}${id}: ${content}`
    })

  if (history.length === 0) return prompt
  return [prompt, "", "Earlier in this scratchpad (oldest first, for context):", ...history].join("\n")
}

function formatSourcePrompt(invocation: ClaimedInvocation, messageIds: boolean): string {
  const prompt = invocation.promptMarkdown.trim() || "(empty message)"
  if (!messageIds || invocation.trigger === REACTION_CAPABILITY || !invocation.sourceMessageId) return prompt
  return `Message ${invocation.sourceMessageId}:\n${prompt}`
}

interface TurnInput {
  content: string
  attachments: DownloadedAttachment[]
}

function turnInput(content: string, { downloaded, oversized }: InboundAttachments): TurnInput {
  const manifest = formatInboundAttachmentManifest(downloaded, oversized)
  return { content: manifest ? `${content}\n\n${manifest}` : content, attachments: downloaded }
}

/** Combines messages answered by one turn into one prompt, most recent last. */
export function buildSteerContent(parts: string[]): string {
  if (parts.length === 1) return parts[0]!
  return ["Handle all of the following together (most recent last):", "", parts.join("\n\n---\n\n")].join("\n")
}

/** Advertised in hello and presence. */
export function supportedCapabilitiesFor({
  sessionControl = false,
  reactions = false,
}: { sessionControl?: boolean; reactions?: boolean } = {}): string[] {
  return [
    ...messageCapabilitiesFor(reactions),
    QUEUED_MESSAGE_CAPABILITY,
    ...(sessionControl ? [SESSION_CONTROL_CAPABILITY] : []),
  ]
}

function messageCapabilitiesFor(reactions: boolean): string[] {
  return reactions ? [...MESSAGE_CAPABILITIES, REACTION_CAPABILITY] : [...MESSAGE_CAPABILITIES]
}

export function effectiveRuntimeManifest(
  manifest: BotRuntimeHello["manifest"] | undefined,
  actuator: SessionControlActuator | undefined
): NonNullable<BotRuntimeHello["manifest"]> {
  return {
    output: { ...(manifest?.output ?? {}) },
    input: { updates: actuator?.steer ? "live" : "restart" },
  }
}

export type ClaimMode = "idle" | "busy" | "running-turn"

/**
 * Idle: everything supported, minus `/enqueue`d messages while `held`. Busy: session
 * control only, so /stop jumps the queue; empty without session control, and callers must
 * not claim then. Running-turn: plain messages only, never `/enqueue`d ones.
 */
export function claimCapabilitiesFor(
  mode: ClaimMode,
  {
    sessionControl = false,
    held = false,
    reactions = false,
  }: { sessionControl?: boolean; held?: boolean; reactions?: boolean } = {}
): string[] {
  if (mode === "running-turn") return messageCapabilitiesFor(reactions)
  if (mode === "busy") return sessionControl ? [SESSION_CONTROL_CAPABILITY] : []
  const supported = supportedCapabilitiesFor({ sessionControl, reactions })
  return held ? supported.filter((capability) => capability !== QUEUED_MESSAGE_CAPABILITY) : supported
}

export function runtimeCapabilitiesFor(
  runtimeSessionId: string,
  actuator: SessionControlActuator | undefined,
  { reactions = false }: { reactions?: boolean } = {}
): Record<string, unknown> {
  return {
    runtimeSessionId,
    supportsActiveScratchpad: true,
    supportsPersistentSessions: true,
    ...(reactions ? { supportsReactions: true } : {}),
    ...(actuator
      ? {
          supportsSessionControlCommands: true,
          sessionControlCommands: [...new Set([...actuator.commands, ENQUEUE_COMMAND])],
          ...(actuator.modelSuggestions ? { modelSuggestions: [...actuator.modelSuggestions] } : {}),
          ...(actuator.thinkingLevels ? { thinkingLevels: [...actuator.thinkingLevels] } : {}),
          ...(actuator.spawnRuntimes ? { spawnRuntimes: [...actuator.spawnRuntimes] } : {}),
          ...(actuator.spawnDefaultRuntime ? { spawnDefaultRuntime: actuator.spawnDefaultRuntime } : {}),
        }
      : {}),
  }
}

export type AdoptRuntimeRunResult =
  | { status: "claimed"; invocationId: string; signal: AbortSignal }
  | Exclude<AdoptRuntimeRunResponse, { status: "claimed" }>

type ObservedClaimPhase = "unstarted" | "processing" | "running" | "terminal"

interface ObservedClaim {
  invocation: RoutedInvocation
  handle: ObservedClaimHandle
  phase: ObservedClaimPhase
  updateInProgress: boolean
  restartPending: boolean
  lifecycle: AbortController
  runningOwnerInvocationId?: string
  steered?: true
}

class StaleInputError extends Error {}

/** The descriptive half of a published presence body; excludes the BIK, which belongs to the running process alone. */
export interface RuntimePresenceReport {
  runtimeKind: string
  instanceId: string
  runtimeSessionId: string
  displayName: string
  status: "available" | "busy" | "offline"
  capabilities: Record<string, unknown>
  manifest: Record<string, unknown>
}

type PresenceBody = RuntimePresenceReport & Record<string, unknown>

export interface RemoteSessionOptions {
  config: RemoteSessionConfig
  client: ThreaClient
  delegate: RemoteSessionDelegate
  runtime: RuntimeDescriptor
  transport?: BotRuntimeTransport
  /**
   * The workspace-wide `delegation:available` nudge; wire it to
   * `DelegationRunner.notifyAvailable()`. Fires only on the SDK-constructed transport.
   */
  onDelegationAvailable?: (payload?: DelegationAvailableNudge) => void
  /** Called with every presence this session publishes, hello included, after the write succeeds. */
  onPresence?: (presence: RuntimePresenceReport) => void
  log?: (message: string) => void
  /** Archive-to-restore grace window override. */
  archiveGraceMs?: number
}

export interface DecisionRequestInput {
  title: string
  /** Markdown shown under the title on the card. */
  body?: string
  options: DecisionOption[]
  allowNote?: boolean
  externalRef?: string
  expiresInMs?: number
  /** Defaults to the active turn's stream, then the root stream. */
  streamId?: string
  /** Defaults to the in-flight invocation on that stream when one is running. */
  invocationId?: string
}

export type DecisionOutcome =
  | { status: "resolved"; optionId: string; note: string | null; decision: DecisionRequest }
  | { status: "cancelled" | "expired"; decision: DecisionRequest }

/** Thrown into every awaiting `requestDecision` when the session tears down. */
export class DecisionAbandonedError extends Error {
  constructor(readonly decisionId: string) {
    super(`Decision ${decisionId} was abandoned: the remote session is shutting down.`)
    this.name = "DecisionAbandonedError"
  }
}

interface PendingDecision {
  decision: DecisionRequest
  sealing?: SealingState
  resolve: (outcome: DecisionOutcome) => void
  reject: (error: Error) => void
}

function decisionAbortError(decisionId: string): Error {
  const error = new Error(`Decision ${decisionId} was aborted by its caller.`)
  error.name = "AbortError"
  return error
}

/** One runtime instance's linked scratchpad session. Connectors call `sendInterim`/`reply` from their runtime. */
export class RemoteSession {
  private readonly config: RemoteSessionConfig
  private readonly client: ThreaClient
  private readonly delegate: RemoteSessionDelegate
  private readonly runtime: RuntimeDescriptor
  private readonly transport: BotRuntimeTransport
  private readonly log: (message: string) => void
  private readonly onPresence: ((presence: RuntimePresenceReport) => void) | undefined
  private readonly bik: BotKeyring
  /** The keyring as last advertised to the server, so a grant only writes presence when it added a key. */
  private advertisedKeyIds = ""
  private publishedCapabilities: string | undefined
  private readonly hello: BotRuntimeHello
  /** This bot's own id, learned from the `bot:hello` ack — a sealed card's AAD names its requester. */
  private botId: string | undefined
  private link: RuntimeSessionLink | undefined
  private linkGeneration = 0
  private claiming = false
  /** Claim HTTP mutates server presence outside presenceTail, so teardown waits for its drain. */
  private claimDrainTask: Promise<boolean> | undefined
  private claimRetryTimer: ReturnType<typeof setTimeout> | undefined
  private controlOptionsTimer: ReturnType<typeof setTimeout> | undefined
  private claimFailures = 0
  private reconnectHandoff = false
  private onHandoffReset: (() => unknown | Promise<unknown>) | undefined
  private reconnectResetTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectFallbackTask: Promise<unknown> | undefined
  private stopped = false
  private readonly archive: ArchiveGraceController
  private pollTimer: ReturnType<typeof setTimeout> | undefined
  /** Consecutive empty poll ticks while the socket is down; drives the poll backoff. */
  private emptyNoSocketPolls = 0
  private readonly inflight = new Map<string, TurnRoute>()
  private readonly completed = new Map<string, TurnRoute>()
  private readonly terminalReplies = new Map<string, { replyDigest?: string }>()
  private nextRouteOrder = 0
  /** Teardown generation fences stale routes from writes, reinsertion, and presence changes. */
  private lifecycle = 0
  private presenceTail: Promise<void> = Promise.resolve()
  private readonly observedClaims = new Map<string, ObservedClaim>()
  /**
   * Per stream, the claimed plain message a running turn could not take; the drain starts
   * the stream's next turn with it once no route remains. `claimForRunningTurn` skips a
   * stream that already has one.
   */
  private readonly nextTurnBacklog = new Map<string, ClaimedInvocation>()
  private readonly cancelledInvocations = new WeakSet<RoutedInvocation>()
  private claimDrainRequested = false
  private claimDrainScheduled = false
  private activeTurnStream: string | undefined
  /** Decisions this session opened and is still awaiting an answer for, keyed by decision id. */
  private readonly pendingDecisions = new Map<string, PendingDecision>()
  private decisionPollTimer: ReturnType<typeof setTimeout> | undefined
  private readonly maxConcurrentTurns: number

  constructor(options: RemoteSessionOptions) {
    const maxConcurrentTurns = options.runtime.maxConcurrentTurns ?? 1
    if (!Number.isInteger(maxConcurrentTurns) || maxConcurrentTurns < 1) {
      throw new Error(`maxConcurrentTurns must be a positive integer, got ${maxConcurrentTurns}`)
    }
    if (maxConcurrentTurns > MAX_CONCURRENT_TURNS) {
      throw new Error(`maxConcurrentTurns must be at most ${MAX_CONCURRENT_TURNS}, got ${maxConcurrentTurns}`)
    }
    this.maxConcurrentTurns = maxConcurrentTurns
    this.config = options.config
    this.client = options.client
    this.delegate = options.delegate
    this.runtime = options.runtime
    this.log = options.log ?? (() => undefined)
    this.onPresence = options.onPresence
    this.archive = new ArchiveGraceController(
      {
        isArchived: async (rootStreamId) => Boolean(await this.client.getStreamArchivedAt(rootStreamId)),
        reattach: () => this.relinkAfterRestore(),
        onDetached: (rootStreamId) => this.detachForArchive(rootStreamId),
        onReattached: async () => {
          await this.syncPresence()
          await this.claimDrain()
        },
        onWindDown: (rootStreamId) => this.windDownForArchive(rootStreamId),
        log: this.log,
      },
      options.archiveGraceMs === undefined ? {} : { graceMs: options.archiveGraceMs }
    )
    this.bik = new BotKeyring({ keyring: () => this.buildKeyring(), log: this.log })
    this.hello = {
      ...this.presenceBody("available"),
      supportedCapabilities: supportedCapabilitiesFor({
        sessionControl: this.sessionControlEnabled,
        reactions: this.reactionsEnabled,
      }),
    }
    this.transport =
      options.transport ??
      new BotRuntimeTransport({
        baseUrl: this.config.baseUrl,
        workspaceId: this.config.workspaceId,
        apiKey: this.config.apiKey,
        hello: this.hello,
        beforeHello: () => this.refreshHelloCapabilities(),
        callbacks: {
          onInvocationAvailable: () => void this.claimDrain(),
          ...(options.onDelegationAvailable
            ? { onDelegationAvailable: (payload: DelegationAvailableNudge) => options.onDelegationAvailable?.(payload) }
            : {}),
          onE2eGrant: (payload) => void this.keyGrantedStreams([payload.streamId]),
          onE2eRevoke: (payload) => void this.keyRevokedStream(payload.streamId),
          onBootstrap: (bootstrap) => {
            if (bootstrap.botId) this.botId = bootstrap.botId
            void this.probeArchiveBackstop()
            if (bootstrap.e2eGrantedStreamIds.length > 0) void this.keyGrantedStreams(bootstrap.e2eGrantedStreamIds)
            if (bootstrap.availableInvocations.length > 0 || bootstrap.ownedClaims.length > 0) void this.claimDrain()
            if (this.pendingDecisions.size > 0) this.scheduleDecisionPoll(0)
          },
          onDisconnected: () => this.handleTransportDisconnected(),
          onSessionArchived: (payload) => void this.handleSessionArchived(payload),
          onSessionRestored: (payload) => void this.handleSessionRestored(payload),
          onDecisionResolved: (payload) => this.handleDecisionPush(payload),
          onDecisionCancelled: (payload) => this.handleDecisionPush(payload),
        },
        log: this.log,
      })
  }

  private get reactionsEnabled(): boolean {
    return this.delegate.reactions === true
  }

  private get sessionControlEnabled(): boolean {
    return Boolean(this.delegate.sessionControl)
  }

  private get held(): boolean {
    return this.delegate.sessionControl?.isHeld?.() ?? false
  }

  private get parallel(): boolean {
    return this.maxConcurrentTurns > 1
  }

  /** Distinct response streams of the in-flight routes. */
  private inflightStreams(): Set<string> {
    return new Set([...this.inflight.values()].map((route) => route.invocation.responseStreamId))
  }

  /** With the serial default this is exactly `inflight.size > 0`. */
  private get atCapacity(): boolean {
    return this.inflightStreams().size >= this.maxConcurrentTurns
  }

  private refreshHelloCapabilities(): void {
    let status: "available" | "busy" | "offline" = "available"
    if (this.stopped || this.archive.detached || !this.link) status = "offline"
    else if (this.reconnectHandoff || this.atCapacity) status = "busy"
    const body = this.presenceBody(status)
    Object.assign(this.hello, body)
    this.hello.supportedCapabilities = supportedCapabilitiesFor({
      sessionControl: this.sessionControlEnabled,
      reactions: this.reactionsEnabled,
    })
    this.reportPresence(body)
  }

  /** The stream of the turn the runtime is executing right now, if any. */
  get activeTurnStreamId(): string | undefined {
    return this.activeTurnStream
  }

  /** The scratchpad root stream, once linked. */
  get rootStreamId(): string | undefined {
    return this.link?.rootStreamId
  }

  /** Claiming an invocation (its input is prepared before the delegate sees it) or holding one open. */
  get busy(): boolean {
    return this.claiming || this.inflight.size > 0
  }

  get statusSnapshot(): RemoteSessionStatusSnapshot {
    let linkState: RemoteSessionStatusSnapshot["linkState"] = this.link ? "linked" : "unlinked"
    if (this.archive.detached) linkState = "detached"
    return {
      stopped: this.stopped,
      linkGeneration: this.linkGeneration,
      linkState,
      rootStreamId: this.link?.rootStreamId ?? this.archive.pendingRootStreamId,
      activeStreamId: this.link?.activeStreamId,
      socketConnected: this.transport.socketConnected,
      inflightCount: this.inflight.size,
      activeTurnStreamId: this.activeTurnStream,
      inflightStreamIds: [...this.inflightStreams()],
      pendingDecisionCount: this.pendingDecisions.size,
    }
  }

  /** Lazy, so an operator who never enables encryption is not asked to pick a key store. */
  private buildKeyring(): E2eKeyring {
    const dir = this.config.keyDir ?? join(homedir(), ".threa", "e2e-keys")
    const account = e2eKeyAccount({
      scope: this.config.keyScope,
      hostname: hostname(),
      instanceId: this.config.instanceId,
      identitySeed: this.config.apiKey,
    })
    const files = new FileKeyStore({ dir })
    const legacyPath = this.config.bikPath ?? join(homedir(), ".threa", `bik-${sanitizeId(this.runtime.kind)}.json`)
    return new E2eKeyring({
      store: resolveKeyStore({
        requested: this.config.keyStore,
        platform: process.platform,
        dir,
        hasExistingFileKey: account === null ? files.hasAny() : files.read(account) !== undefined,
      }),
      account,
      mint: mintE2eKeyRecord,
      legacy: () => readLegacyBikFile(legacyPath),
      log: this.log,
    })
  }

  async start(): Promise<void> {
    await this.bik.ensure()
    this.advertisedKeyIds = this.bik.identities.map((identity) => identity.publicKeyId).join(",")
    Object.assign(this.hello, this.bik.presenceFields())
    await this.verifyPrincipal()
    void this.loadSessionControlOptions()
    await this.ensureLink()
    if (this.stopped) return
    await this.transport.connect()
    this.startPoll()
    await this.claimDrain()
  }

  private async loadSessionControlOptions(failures = 0): Promise<void> {
    const control = this.delegate.sessionControl
    if (!control?.loadOptions || this.stopped) return
    try {
      await control.loadOptions()
    } catch (error) {
      if (this.stopped) return
      const delay = Math.min(CONTROL_OPTIONS_RETRY_CAP_MS, CONTROL_OPTIONS_RETRY_BASE_MS * 2 ** failures)
      this.log(`session-control options unavailable, retrying in ${delay}ms: ${this.summarize(error)}`)
      this.controlOptionsTimer = setTimeout(() => void this.loadSessionControlOptions(failures + 1), delay)
      return
    }
    if (this.stopped) return
    if (failures > 0) this.log(`session-control options loaded on attempt ${failures + 1}`)
    this.controlOptionsTimer = setTimeout(() => void this.loadSessionControlOptions(), CONTROL_OPTIONS_REFRESH_MS)
    const advertised = JSON.stringify(
      runtimeCapabilitiesFor(this.config.runtimeSessionId, control, { reactions: this.reactionsEnabled })
    )
    if (this.link && advertised !== this.publishedCapabilities) await this.syncPresence()
  }

  /** Create (or recover) the scratchpad link. Best-effort so a transient Threa outage self-heals on the next poll tick. */
  private async ensureLink(): Promise<void> {
    if (this.link || this.stopped || this.archive.detached) return
    try {
      await this.createLink()
    } catch (error) {
      this.log(`could not link to Threa (will retry): ${this.summarize(error)}${this.linkErrorHint(error)}`)
      if (error instanceof ThreaApiError && error.code === "SCRATCHPAD_ARCHIVED") {
        try {
          await this.delegate.onLinkRefusedArchived?.({ rootStreamId: this.config.expectedRootStreamId })
        } catch (hookError) {
          this.log(`onLinkRefusedArchived failed: ${this.summarize(hookError)}`)
        }
      }
    }
  }

  /** The reattach hook: a confirmed link is what cancels the grace, so failure must read as "still archived". */
  private async relinkAfterRestore(): Promise<boolean> {
    try {
      return await this.createLink()
    } catch (error) {
      this.log(`reattach link failed: ${this.summarize(error)}${this.linkErrorHint(error)}`)
      return false
    }
  }

  private async createLink(): Promise<boolean> {
    const generation = this.archive.generation
    const link = await this.createSession()
    if (this.stopped) return false
    if (this.archive.generation !== generation) {
      this.log("link response raced an archive state change — dropped; the next probe decides")
      return false
    }
    await this.delegate.onLinked?.(link)
    if (this.stopped) return false
    if (this.archive.generation !== generation) {
      this.log("link response raced an archive state change — dropped; the next probe decides")
      return false
    }
    this.link = link
    this.linkGeneration += 1
    this.log(`linked to scratchpad ${this.config.baseUrl}${this.link.streamUrlPath}`)
    if (!this.archive.detached) await this.syncPresence()
    return true
  }

  /** Actionable next step for the link failures a retry alone will never fix. */
  private linkErrorHint(error: unknown): string {
    if (!(error instanceof ThreaApiError)) return ""
    if (error.status === 401 || error.status === 403) {
      return " — check THREA_API_KEY (must be a bot key, threa_bk_…) and THREA_WORKSPACE_ID"
    }
    if (error.code === "SCRATCHPAD_ARCHIVED" && !this.archive.detached) {
      return this.config.coldStartIfArchived === "wait"
        ? " — waiting for the scratchpad to be unarchived"
        : " — the server does not support ifArchived replace yet; unarchive the scratchpad in Threa to link"
    }
    return ""
  }

  async shutdown(options: ShutdownOptions = {}): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    if (this.pollTimer) clearTimeout(this.pollTimer)
    if (this.claimRetryTimer) clearTimeout(this.claimRetryTimer)
    this.claimRetryTimer = undefined
    if (this.controlOptionsTimer) clearTimeout(this.controlOptionsTimer)
    this.controlOptionsTimer = undefined
    this.archive.stop()
    const withdrawals = this.abandonPendingDecisions()
    this.resetReconnectHandoff()
    await this.reconnectFallbackTask
    this.transport.disconnect()
    const routes = this.revokeAllRoutes()
    await this.waitForClaimDrain()
    await Promise.all([this.enqueueOfflinePresence(() => this.stopped), withdrawals])
    if (options.hostGone && routes.length > 0) {
      this.log(`host gone: leaving ${routes.length} in-flight claim(s) to lapse for the revived session`)
      return
    }
    await this.failUnansweredRoutes(routes)
  }

  private revokeAllRoutes(): TurnRoute[] {
    this.lifecycle += 1
    const inflight = [...this.inflight.values()]
    for (const route of inflight) route.revoke()
    for (const route of this.completed.values()) route.revoke()
    for (const context of this.observedClaims.values()) this.fenceObservedClaim(context.invocation)
    this.nextTurnBacklog.clear()
    this.inflight.clear()
    this.completed.clear()
    this.terminalReplies.clear()
    return inflight
  }

  private async failUnansweredRoutes(routes: TurnRoute[]): Promise<void> {
    await Promise.allSettled(
      routes.map((route) =>
        Promise.resolve(route.closing)
          .catch(() => undefined)
          .then(() => {
            if (route.state === "closed") return undefined
            return Promise.allSettled(
              [route.invocation, ...route.contributors].map((invocation) =>
                this.client.fail(invocation.id, {
                  instanceId: this.config.instanceId,
                  claimToken: invocation.claimToken,
                  errorMessage: this.runtime.shutdownErrorMessage,
                })
              )
            )
          })
      )
    )
  }

  private async verifyPrincipal(): Promise<void> {
    try {
      const me = await this.client.getMe()
      if (me.kind !== "bot") {
        this.log("WARNING: the configured API key is not a bot key (threa_bk_…). Bot-runtime endpoints will reject it.")
      }
    } catch (error) {
      this.log(`could not verify principal (continuing): ${this.summarize(error)}`)
    }
  }

  private async createSession(): Promise<RuntimeSessionLink> {
    const e2e = this.config.e2e ? await this.resolveE2eCreateBlock() : undefined
    const link = await this.client.createSession({
      runtimeKind: this.runtime.kind,
      instanceId: this.config.instanceId,
      runtimeSessionId: this.config.runtimeSessionId,
      displayName: this.config.displayName,
      ...(this.config.localCwd ? { localCwd: this.config.localCwd } : {}),
      ifArchived: this.archive.detached ? "wait" : (this.config.coldStartIfArchived ?? "replace"),
      ifMissing: this.config.expectedRootStreamId ? "error" : (this.config.coldStartIfMissing ?? "create"),
      ...(this.config.defaultLabel && { labelName: this.config.defaultLabel }),
      ...(e2e ? { e2e: { ownerKeyId: e2e.ownerKeyId } } : {}),
    })
    if (this.config.expectedRootStreamId && link.rootStreamId !== this.config.expectedRootStreamId) {
      throw new Error(
        `Session link root mismatch: expected ${this.config.expectedRootStreamId}, got ${link.rootStreamId}`
      )
    }
    if (this.config.e2e && link.e2eEnabled !== true) {
      this.log(
        `WARNING: e2e is enabled but the resumed scratchpad ${link.rootStreamId} is plaintext ` +
          "(it predates the setting). Archive it to get a fresh encrypted scratchpad on the next start."
      )
      return link
    }
    if (e2e && link.e2eEnabled === true) {
      await this.provisionE2eStreamKey(link, e2e)
    }
    return link
  }

  /**
   * The owner-key half of an E2E create. Throws an actionable message when the owner has
   * no encryption key; `ensureLink` retries each tick, so it heals once they set one up.
   */
  private async resolveE2eCreateBlock(): Promise<{ ownerKeyId: string; ownerPublicKey: string }> {
    let ownerKey: { keyId: string; publicKey: string }
    try {
      ownerKey = await this.client.getOwnerE2eKey()
    } catch (error) {
      if (error instanceof ThreaApiError && error.status === 404) {
        throw new Error(
          "e2e is enabled but the bot owner has not set up encryption in Threa yet — " +
            "set an encryption passphrase in the app, then this session will link encrypted."
        )
      }
      throw error
    }
    return { ownerKeyId: ownerKey.keyId, ownerPublicKey: ownerKey.publicKey }
  }

  /**
   * Mints the generation-0 stream key wrapped to the owner's UIK and this install's BIK.
   * Nobody can seal into the scratchpad until it lands, so failures retry in place; a 409
   * means an earlier attempt landed.
   */
  private async provisionE2eStreamKey(
    link: RuntimeSessionLink,
    e2e: { ownerKeyId: string; ownerPublicKey: string }
  ): Promise<void> {
    const bik = await this.bik.identityForStream(link.rootStreamId)
    if (!bik) {
      throw new Error("e2e is enabled but this install could not create a bot identity key (see earlier log)")
    }
    await this.advertiseKeyring()
    const { wraps } = await mintStreamKeyWraps({
      streamId: link.rootStreamId,
      keyGeneration: 0,
      recipients: [
        { recipientKind: "user", recipientKeyId: e2e.ownerKeyId, publicKeyBase64: e2e.ownerPublicKey },
        { recipientKind: "bot", recipientKeyId: bik.publicKeyId, publicKeyBase64: bik.publicKeyBase64 },
      ],
    })
    for (let attempt = 1; ; attempt++) {
      try {
        await this.client.provisionStreamKeyWraps(link.rootStreamId, { keyGeneration: 0, wraps })
        this.log(`provisioned encrypted scratchpad ${link.rootStreamId} (gen 0, owner + BIK wraps)`)
        return
      } catch (error) {
        if (error instanceof ThreaApiError && error.status === 409) return
        if (attempt >= 3) throw error
        await new Promise((resolve) => setTimeout(resolve, attempt * 1_000))
      }
    }
  }

  /** Returns whether at least one invocation was claimed (feeds the poll backoff reset). */
  private claimDrain(): Promise<boolean> {
    if (this.stopped || this.claimRetryTimer || this.archive.detached || this.reconnectHandoff) {
      return Promise.resolve(false)
    }
    if (this.claiming || this.claimDrainTask) {
      this.claimDrainRequested = true
      return Promise.resolve(false)
    }
    this.claiming = true
    const task = this.runClaimDrain()
    this.claimDrainTask = task
    const clear = () => {
      if (this.claimDrainTask === task) this.claimDrainTask = undefined
      this.scheduleRequestedClaimDrain()
    }
    void task.then(clear, clear)
    return task
  }

  private async runClaimDrain(): Promise<boolean> {
    let claimedAny = false
    const stoppedStreams = new Set<string>()
    try {
      for (let i = 0; i < MAX_CLAIMS_PER_DRAIN; i++) {
        if (this.reconnectHandoff || this.stopped || this.archive.detached) break
        const busy = this.atCapacity
        if (busy && !this.sessionControlEnabled) break
        const exclude = busy ? [] : [...new Set([...this.inflightStreams(), ...stoppedStreams])]
        const waiting = busy ? undefined : this.takeNextTurnBacklog(stoppedStreams)
        const fresh = waiting ? null : await this.claimNext(busy ? "busy" : "idle", undefined, exclude)
        const steering = !waiting && !fresh
        const invocation = waiting ?? fresh ?? (await this.claimForRunningTurn())
        if (!invocation) break
        claimedAny = true
        this.markClaimProcessing(invocation)
        if (this.isClaimCancelled(invocation)) continue
        if (isSessionControlInvocation(invocation)) {
          const isStop = parseSessionControlCommand(invocation)?.name === "stop"
          await this.handleSessionControl(invocation)
          if (isStop) {
            if (this.parallel) {
              stoppedStreams.add(invocation.responseStreamId)
              continue
            }
            this.claimDrainRequested = false
            break
          }
          continue
        }
        if (!steering && this.routeForStream(invocation.responseStreamId)) {
          if (!exclude.includes(invocation.responseStreamId)) {
            if (this.held || invocation.requiredCapability === QUEUED_MESSAGE_CAPABILITY) {
              this.deferToNextTurn(invocation)
            } else {
              await this.steerRunningTurn(invocation)
            }
            continue
          }
          this.log(
            `claimed ${invocation.id} for busy stream ${invocation.responseStreamId}: server ignored excludeResponseStreamIds`
          )
          await this.failInvocation(invocation, "Threa server ignored excludeResponseStreamIds; resend the message")
          continue
        }
        if (steering) {
          await this.steerRunningTurn(invocation)
          continue
        }
        const deferred = await this.startFoldedTurn(invocation)
        for (const control of deferred) {
          if (parseSessionControlCommand(control)?.name === "stop") {
            await this.handleSessionControl(control)
            if (this.parallel) {
              stoppedStreams.add(control.responseStreamId)
              continue
            }
            this.claimDrainRequested = false
            return claimedAny
          }
          await this.handleSessionControl(control)
        }
      }
    } catch (error) {
      this.log(`claim failed: ${this.summarize(error)}`)
    } finally {
      this.claiming = false
    }
    return claimedAny
  }

  private async waitForClaimDrain(): Promise<void> {
    await this.claimDrainTask
  }

  /** Claim one invocation; a reaction's prompt becomes its rendered turn, and malformed metadata fails the claim loudly. */
  private async claimInvocation(
    mode: ClaimMode,
    responseStreamId?: string,
    excludeResponseStreamIds: string[] = []
  ): Promise<ClaimedInvocation | null> {
    const invocation = await this.claimAndHydrate(mode, responseStreamId, excludeResponseStreamIds)
    if (!invocation || invocation.trigger !== "reaction") return invocation
    const prompt = reactionTurnPrompt(invocation)
    if (prompt === null) {
      this.log(`reaction claim ${invocation.id} has malformed metadata`)
      await this.failFencedInvocation(invocation, "Reaction turn failed: malformed reaction metadata")
      return null
    }
    return { ...invocation, promptMarkdown: prompt }
  }

  /**
   * Hydrates a sealed claim in place (decrypted trigger and history plus the
   * {@link SealingState} writes seal with), so only write paths branch on `sealing`. A
   * hydration failure fails the invocation with a scrubbed reason and reports nothing
   * claimed rather than throwing the drain into a TTL-recycle loop.
   */
  private async claimAndHydrate(
    mode: ClaimMode,
    responseStreamId?: string,
    excludeResponseStreamIds: string[] = []
  ): Promise<ClaimedInvocation | null> {
    if (this.claimRetryTimer) return null
    let invocation: ClaimedInvocation | null
    try {
      invocation = await this.client.claim({
        ...this.claimBody(mode, excludeResponseStreamIds),
        ...(responseStreamId ? { responseStreamId } : {}),
      })
      this.claimFailures = 0
    } catch (error) {
      this.scheduleClaimRetry(error)
      throw error
    }
    if (!invocation || invocation.sealedContext === undefined) return invocation
    const fail = async (reason: string): Promise<null> => {
      this.log(`sealed claim ${invocation.id} unusable: ${reason}`)
      await this.client
        .fail(invocation.id, {
          instanceId: this.config.instanceId,
          claimToken: invocation.claimToken,
          errorMessage: `Sealed turn failed: ${reason}`.slice(0, 200),
        })
        .catch(() => undefined)
      return null
    }
    const sealed = parseSealedTurnContext(invocation.sealedContext)
    if (!sealed) return fail("malformed sealedContext")
    const identities = await this.bik.ensureForStream(invocation.rootStreamId)
    if (identities.length === 0) return fail("no bot identity key")
    try {
      const opened = await openSealedTurnContext({ sealed, identities, streamId: invocation.rootStreamId })
      const messages: ExternalHistoryMessage[] = opened.history.map((item) => ({
        messageId: `${SEALED_HISTORY_ID_PREFIX}${item.sequence}`,
        role: item.role,
        authorId: "",
        authorType: item.role === "assistant" ? "bot" : "user",
        contentMarkdown: item.contentMarkdown,
        createdAt: "",
      }))
      const historyRefs = opened.history.flatMap((item) => item.attachmentRefs)
      return {
        ...invocation,
        sealedContext: undefined,
        promptMarkdown: opened.promptMarkdown,
        sealing: opened.sealing,
        ...(opened.promptAttachmentRefs.length > 0 || historyRefs.length > 0
          ? { sealedAttachments: { prompt: opened.promptAttachmentRefs, history: historyRefs } }
          : {}),
        ...(messages.length > 0 ? { context: { kind: "inline" as const, messages } } : {}),
      }
    } catch (error) {
      return fail(scrubSealedError(error))
    }
  }

  private scheduleClaimRetry(error: unknown): void {
    if (this.stopped || this.archive.detached || this.claimRetryTimer) return
    if (error instanceof ThreaApiError && error.status < 500 && !RETRYABLE_POST_STATUSES.has(error.status)) return
    const backoff = Math.min(CLAIM_RETRY_CAP_MS, this.config.pollMs * 2 ** this.claimFailures)
    this.claimFailures++
    const retryAfter = error instanceof ThreaApiError ? (error.retryAfterMs ?? 0) : 0
    const delay = Math.min(2_147_483_647, Math.max(backoff, retryAfter))
    this.log(`claim failed; retrying in ${delay}ms: ${this.summarize(error)}`)
    this.claimRetryTimer = setTimeout(() => {
      this.claimRetryTimer = undefined
      this.requestClaimDrain()
    }, delay)
  }

  private adoptionTail: Promise<unknown> = Promise.resolve()

  /** Observe existing native work without delivering input. The signal ends observation, never the native run. */
  adoptRuntimeRun(input: AdoptRuntimeRunInput): Promise<AdoptRuntimeRunResult> {
    const task = this.adoptionTail.then(() => this.adoptRuntimeRunSerial(input))
    this.adoptionTail = task.catch(() => undefined)
    return task
  }

  private async adoptRuntimeRunSerial(input: AdoptRuntimeRunInput): Promise<AdoptRuntimeRunResult> {
    const lifecycle = this.lifecycle
    const linkGeneration = this.linkGeneration
    const available = () =>
      !this.stopped &&
      !this.archive.detached &&
      !!this.link &&
      lifecycle === this.lifecycle &&
      linkGeneration === this.linkGeneration
    if (!available()) throw new Error("Cannot adopt a run without a live session link.")
    const result = await this.client.adoptRuntimeRun({
      ...input,
      instanceId: this.config.instanceId,
      runtimeSessionId: this.config.runtimeSessionId,
      claimTtlSeconds: CLAIM_TTL_SECONDS,
    })
    if (!available()) {
      if (result.status === "claimed") {
        await this.failFencedInvocation(result.invocation, this.runtime.shutdownErrorMessage)
      }
      throw new Error("Session changed while adopting the run.")
    }
    if (result.status !== "claimed") return result
    const invocation = result.invocation
    const existing = this.inflight.get(invocation.id)
    if (
      existing &&
      existing.invocation.claimToken === invocation.claimToken &&
      !existing.isFenced(this.lifecycle) &&
      existing.state !== "closed"
    ) {
      return { status: "claimed", invocationId: invocation.id, signal: existing.observation.signal }
    }
    const route = existing ?? this.registerTurn(invocation)
    try {
      if (existing) {
        await existing.enqueue(async () => {
          if (existing.isFenced(this.lifecycle) || existing.state === "closed")
            throw new Error("Run observation ended while refreshing its claim.")
          this.fenceObservedClaim(existing.invocation)
          existing.refreshRuntimeClaim(invocation)
        })
      }
      await this.observeInvocation(invocation)
      if (!available() || route.isFenced(this.lifecycle) || this.isClaimCancelled(invocation)) {
        throw new Error("Run observation ended while adopting the run.")
      }
      const context = this.observedClaims.get(invocation.id)
      if (context) context.phase = "running"
      void this.syncPresence()
      return { status: "claimed", invocationId: invocation.id, signal: route.observation.signal }
    } catch (error) {
      this.clearInflight(invocation.id)
      this.fenceObservedClaim(invocation)
      await this.failFencedInvocation(invocation, this.runtime.shutdownErrorMessage)
      throw error
    }
  }

  private async claimNext(
    mode: ClaimMode,
    responseStreamId?: string,
    excludeResponseStreamIds: string[] = []
  ): Promise<ClaimedInvocation | null> {
    const lifecycle = this.lifecycle
    const invocation = await this.claimInvocation(mode, responseStreamId, excludeResponseStreamIds)
    if (!invocation || this.stopped || this.archive.detached || lifecycle !== this.lifecycle) return null
    await this.observeInvocation(invocation)
    return this.isClaimCancelled(invocation) ? null : invocation
  }

  private async observeInvocation(invocation: RoutedInvocation): Promise<void> {
    const identities = invocation.sealing ? this.bik.identities : []
    const current = () => this.observedClaims.get(invocation.id)?.invocation === invocation
    const handle = this.transport.observeClaim({
      invocationId: invocation.id,
      claimToken: invocation.claimToken,
      sourceRevision: invocation.sourceRevision,
      claimTtlSeconds: CLAIM_TTL_SECONDS,
      instanceId: this.config.instanceId,
      callbacks: {
        onInputUpdated: (update, signal) =>
          current() ? this.applyInputUpdate(invocation.id, update, signal) : Promise.resolve("restart-required"),
        onCancelled: () => {
          if (current())
            this.terminalizeObservedClaim(invocation.id, "Folded input was cancelled while the turn was running.")
        },
        onClaimLost: () => {
          if (current())
            this.terminalizeObservedClaim(invocation.id, "Folded claim ownership was lost while the turn was running.")
        },
      },
      ...(invocation.sealing && identities.length > 0
        ? {
            sealed: {
              identities,
              streamId: invocation.rootStreamId,
              callbackToken: invocation.sealing.callbackToken,
            },
          }
        : {}),
    })
    this.observedClaims.set(invocation.id, {
      invocation,
      handle,
      phase: "unstarted",
      updateInProgress: false,
      restartPending: false,
      lifecycle: new AbortController(),
    })
    await handle.sync()
  }

  private markClaimProcessing(invocation: RoutedInvocation): void {
    const context = this.observedClaims.get(invocation.id)
    if (context && context.invocation === invocation && context.phase === "unstarted") context.phase = "processing"
  }

  private installInputUpdate(context: ObservedClaim, update: InvocationInputUpdate): void {
    Object.assign(context.invocation, {
      promptMarkdown: update.promptMarkdown,
      sourceRevision: update.sourceRevision,
      ...(update.delivery === "sealed"
        ? {
            sealing: update.sealing,
            sealedAttachments: {
              prompt: update.attachmentRefs,
              history: context.invocation.sealedAttachments?.history ?? [],
            },
          }
        : { sealing: undefined, sealedAttachments: undefined }),
    })
    this.inflight.get(context.invocation.id)?.discardPrepared()
  }

  private abortForInputRestart(context: ObservedClaim): void {
    context.restartPending = true
    context.updateInProgress = false
    this.cancelledInvocations.add(context.invocation)
    this.abortRunningTurnForContext(context, "Folded input changed while the turn was running.")
  }

  private abortRunningTurnForContext(context: ObservedClaim, ownerFailure: string): void {
    const ownerId = context.runningOwnerInvocationId
    if (context.steered && ownerId && context.invocation.sourceMessageId !== null) {
      this.unbindRunningOwner(ownerId, [context.invocation])
      return
    }
    const running = this.inflight.get(context.invocation.id) ?? (ownerId ? this.inflight.get(ownerId) : undefined)
    if (!running) return
    try {
      if (running.invocation.sourceMessageId !== null)
        this.delegate.sessionControl?.interrupt(running.invocation.responseStreamId)
    } catch {}
    running.execution.abort()
    this.clearInflight(running.invocation.id)
    if (this.activeTurnStream === running.invocation.responseStreamId) this.activeTurnStream = undefined

    const affected = [running.invocation, ...running.contributors].filter(
      (invocation) => invocation !== context.invocation
    )
    for (const invocation of affected) this.fenceObservedClaim(invocation)
    void Promise.all(affected.map((invocation) => this.failFencedInvocation(invocation, ownerFailure))).finally(() => {
      void this.syncPresence()
    })
  }

  private async applyInputUpdate(
    invocationId: string,
    update: InvocationInputUpdate,
    signal: AbortSignal
  ): Promise<"applied" | "restart-required"> {
    const context = this.observedClaims.get(invocationId)
    if (context?.invocation.sourceMessageId === null) return "restart-required"
    if (
      signal.aborted ||
      !context ||
      context.phase === "terminal" ||
      (update.delivery === "sealed" && !update.sealing)
    ) {
      return "restart-required"
    }
    if (context.phase === "unstarted") {
      this.installInputUpdate(context, update)
      return signal.aborted ? "restart-required" : "applied"
    }
    if (context.phase !== "running" || context.restartPending) {
      this.abortForInputRestart(context)
      return "restart-required"
    }

    const steer = this.delegate.sessionControl?.steer
    const ownerId = context.steered ? context.runningOwnerInvocationId : invocationId
    const route = ownerId ? this.inflight.get(ownerId) : undefined
    if (!steer || !route || !this.isOpen(route)) {
      this.abortForInputRestart(context)
      return "restart-required"
    }

    context.updateInProgress = true
    this.installInputUpdate(context, update)
    try {
      if (signal.aborted) throw signal.reason
      const input = context.steered
        ? await this.steerContent(context.invocation, { strictAttachments: true, signal })
        : await this.buildTurnContent(context.invocation, { strictAttachments: true, signal })
      if (signal.aborted || this.isClaimCancelled(context.invocation)) throw signal.reason
      const interruptOnAbort = () => this.abortForInputRestart(context)
      signal.addEventListener("abort", interruptOnAbort, { once: true })
      let steered: boolean
      try {
        if (signal.aborted) throw signal.reason
        steered = await steer.call(
          this.delegate.sessionControl,
          input.content,
          context.invocation.responseStreamId,
          input.attachments,
          { edit: true }
        )
      } finally {
        signal.removeEventListener("abort", interruptOnAbort)
      }
      if (signal.aborted || this.isClaimCancelled(context.invocation) || !steered) {
        this.abortForInputRestart(context)
        return "restart-required"
      }
      context.updateInProgress = false
      route.touchIdleTimeout()
      if (context.steered) void this.recordSteps(route.invocation.id, [{ stepType: "steer", content: input.content }])
      return "applied"
    } catch {
      this.abortForInputRestart(context)
      return "restart-required"
    }
  }

  private terminalizeObservedClaim(invocationId: string, ownerFailure: string): void {
    const context = this.observedClaims.get(invocationId)
    if (!context || context.phase === "terminal") return
    this.fenceObservedClaim(context.invocation)
    this.abortRunningTurnForContext(context, ownerFailure)
    if (!this.stopped && !this.archive.detached) void this.syncPresence()
    this.requestClaimDrain()
  }

  private requestClaimDrain(): void {
    this.claimDrainRequested = true
    this.scheduleRequestedClaimDrain()
  }

  private scheduleRequestedClaimDrain(): void {
    if (!this.claimDrainRequested || this.claimDrainScheduled || this.claiming || this.stopped || this.archive.detached)
      return
    this.claimDrainScheduled = true
    setTimeout(() => {
      this.claimDrainScheduled = false
      if (!this.claimDrainRequested || this.stopped || this.archive.detached) return
      this.claimDrainRequested = false
      void this.claimDrain().finally(() => this.scheduleRequestedClaimDrain())
    }, 0)
  }

  private isClaimCancelled(invocation: RoutedInvocation): boolean {
    return this.cancelledInvocations.has(invocation)
  }

  private isOutputCurrent(invocation: RoutedInvocation, sourceRevision = invocation.sourceRevision): boolean {
    const context = this.observedClaims.get(invocation.id)
    return (
      !this.isClaimCancelled(invocation) &&
      invocation.sourceRevision === sourceRevision &&
      context?.phase !== "terminal" &&
      context?.restartPending !== true &&
      context?.updateInProgress !== true
    )
  }

  private releaseObservation(invocationId: string): void {
    const context = this.observedClaims.get(invocationId)
    if (!context) return
    context.phase = "terminal"
    context.handle.unregister()
    this.observedClaims.delete(invocationId)
  }

  private fenceObservedClaim(invocation: RoutedInvocation): void {
    this.cancelledInvocations.add(invocation)
    const context = this.observedClaims.get(invocation.id)
    if (!context) return
    context.lifecycle.abort()
    context.handle.dispose()
    this.observedClaims.delete(invocation.id)
  }

  private async failFencedInvocation(invocation: RoutedInvocation, errorMessage: string): Promise<void> {
    const scrubbed = invocation.sealing ? "Sealed turn failed" : errorMessage.slice(0, 1000)
    await this.client
      .fail(invocation.id, {
        instanceId: this.config.instanceId,
        claimToken: invocation.claimToken,
        errorMessage: scrubbed,
      })
      .catch((error) => this.log(`invocation fail write failed: ${this.summarize(error)}`))
  }

  /**
   * One turn answers this message and every ordinary message queued behind it; the folded
   * ones close without a reply of their own. Session-control commands the sweep pulled up
   * are returned, never folded as text, so a queued `/stop` still stops the turn.
   */
  private async startFoldedTurn(invocation: ClaimedInvocation): Promise<ClaimedInvocation[]> {
    const primary = await this.buildTurnContent(invocation)
    if (this.isClaimCancelled(invocation)) return []
    const folded: ClaimedInvocation[] = []
    const control: ClaimedInvocation[] = []
    try {
      for (let i = 1; i < FOLD_LIMIT; i++) {
        const extra = await this.claimNext("idle", invocation.responseStreamId).catch(() => null)
        if (!extra) break
        this.markClaimProcessing(extra)
        if (this.isClaimCancelled(extra)) continue
        if (isSessionControlInvocation(extra)) {
          control.push(extra)
          break
        }
        folded.push(extra)
      }
      const foldedParts = await this.foldedTurnParts(folded)
      if (this.stopped || this.archive.detached) {
        return control
      }
      if (this.isClaimCancelled(invocation)) return control
      const liveFolded = foldedParts.map(({ invocation: item }) => item)
      const inputs = [primary, ...foldedParts.map((part) => part.input)]
      this.bindRunningOwner(invocation.id, liveFolded)
      await this.deliverTurn(
        invocation,
        {
          content: buildSteerContent(inputs.map((input) => input.content)),
          attachments: inputs.flatMap((input) => input.attachments),
        },
        liveFolded
      )
    } catch (error) {
      const reason = `Could not start the turn: ${this.summarize(error)}`
      this.clearInflight(invocation.id)
      await this.failInvocation(invocation, reason).catch(() => undefined)
      await Promise.all(folded.map((item) => this.failInvocation(item, reason).catch(() => undefined)))
    }
    return control
  }

  /** Content of the folded messages still live after downloads; `observeClaim` renews each claim, so slow downloads cannot expire them. */
  private async foldedTurnParts(
    folded: ClaimedInvocation[]
  ): Promise<Array<{ invocation: ClaimedInvocation; input: TurnInput }>> {
    const parts: Array<{ invocation: ClaimedInvocation; input: TurnInput }> = []
    for (const item of folded) {
      if (this.isClaimCancelled(item)) continue
      parts.push({ invocation: item, input: await this.buildTurnContent(item) })
    }
    return parts.filter((part) => !this.isClaimCancelled(part.invocation))
  }

  private bindRunningOwner(ownerInvocationId: string, dependencies: ClaimedInvocation[]): void {
    const running = this.inflight.get(ownerInvocationId)
    for (const dependency of dependencies) {
      const context = this.observedClaims.get(dependency.id)
      if (context && context.invocation === dependency) {
        context.runningOwnerInvocationId = ownerInvocationId
        if (context.phase === "processing") context.phase = "running"
      }
      if (running && !running.contributors.some((item) => item.id === dependency.id)) {
        running.contributors.push(dependency)
      }
    }
  }

  private unbindRunningOwner(ownerInvocationId: string, dependencies: ClaimedInvocation[]): void {
    const ids = new Set(dependencies.map((item) => item.id))
    const running = this.inflight.get(ownerInvocationId)
    if (running) running.contributors = running.contributors.filter((item) => !ids.has(item.id))
    for (const dependency of dependencies) {
      const context = this.observedClaims.get(dependency.id)
      if (context?.runningOwnerInvocationId === ownerInvocationId) context.runningOwnerInvocationId = undefined
    }
  }

  private async completeContributors(route: TurnRoute): Promise<void> {
    await Promise.all(route.contributors.map((invocation) => this.completeNoResponse(invocation)))
  }

  private async failContributors(route: TurnRoute, reason: string): Promise<void> {
    await Promise.all(route.contributors.map((invocation) => this.failInvocation(invocation, reason)))
  }

  /** Register an invocation as the in-flight turn and push its content to the runtime. */
  private async deliverTurn(
    invocation: ClaimedInvocation,
    input: TurnInput,
    inputDependencies: ClaimedInvocation[] = []
  ): Promise<void> {
    if (this.isClaimCancelled(invocation)) throw new Error("invocation request is closed")
    this.registerTurn(invocation, inputDependencies)
    this.activeTurnStream = invocation.responseStreamId
    await this.syncPresence()
    await this.recordForwardedStep(invocation).catch(() => undefined)
    if (
      this.stopped ||
      this.archive.detached ||
      !this.inflight.has(invocation.id) ||
      this.isClaimCancelled(invocation) ||
      inputDependencies.some((item) => this.isClaimCancelled(item))
    ) {
      throw new Error("session went offline or its input changed before the turn could be delivered")
    }
    await this.delegate.deliverTurn({
      invocationId: invocation.id,
      streamId: invocation.responseStreamId,
      rootStreamId: invocation.rootStreamId,
      sourceMessageId: invocation.sourceMessageId,
      content: input.content,
      messageText: invocation.promptMarkdown.trim(),
      attachments: input.attachments,
      sealed: invocation.sealing !== undefined,
    })
    const dependencyChanged = inputDependencies.some((item) => this.isClaimCancelled(item))
    if (!this.inflight.has(invocation.id) || this.isClaimCancelled(invocation) || dependencyChanged) {
      if (dependencyChanged) {
        try {
          this.delegate.sessionControl?.interrupt(invocation.responseStreamId)
        } catch {}
      }
      throw new Error("invocation input changed while the runtime was accepting the turn")
    }
    const observed = this.observedClaims.get(invocation.id)
    if (observed && observed.phase === "processing") observed.phase = "running"
  }

  /** The turn-handed-to-runtime trace note — sealed under the stream key on an E2E turn. */
  private async recordForwardedStep(invocation: ClaimedInvocation): Promise<void> {
    const forwardedNote = this.runtime.forwardedNote
    if (forwardedNote === undefined) return
    const sourceRevision = invocation.sourceRevision
    if (invocation.sealing) {
      const sealing = invocation.sealing
      const frame = await sealStep(sealing, "thinking", forwardedNote)
      if (!this.isOutputCurrent(invocation, sourceRevision)) return
      await this.transport.recordSealedSteps(invocation.id, sealing.callbackToken, [frame])
      return
    }
    if (!this.isOutputCurrent(invocation, sourceRevision)) return
    await this.transport.recordSteps(
      invocation.id,
      invocation.claimToken,
      [{ stepType: "thinking", content: forwardedNote }],
      this.runtime.busyStatusText
    )
  }

  /** For session-authored text or no response; final replies and idle timeouts use the prepared-close path instead. */
  private async completeTurn(
    invocation: RoutedInvocation,
    body: { markdown?: string; noResponse?: true; metadata?: Record<string, unknown>; signal?: AbortSignal }
  ): Promise<void> {
    const signal = body.signal ?? this.observedClaims.get(invocation.id)?.lifecycle.signal
    if (signal?.aborted || this.isClaimCancelled(invocation)) throw new Error("invocation request is closed")
    const sourceRevision = invocation.sourceRevision
    const assertCurrent = (): void => {
      if (signal?.aborted || !this.isOutputCurrent(invocation, sourceRevision)) {
        throw new Error("invocation request is closed")
      }
    }
    if (invocation.sealing) {
      const sealing = invocation.sealing
      const payload = body.markdown
        ? { sourceRevision, reply: await sealReply(sealing, body.markdown) }
        : { noResponse: true as const, sourceRevision }
      assertCurrent()
      await this.client.completeSealed(invocation.id, sealing.callbackToken, payload, signal)
      assertCurrent()
      this.releaseObservation(invocation.id)
      return
    }
    assertCurrent()
    await this.client.complete(
      invocation.id,
      {
        instanceId: this.config.instanceId,
        claimToken: invocation.claimToken,
        sourceRevision,
        ...(body.markdown ? { finalMessageMarkdown: body.markdown } : { noResponse: true }),
        ...(body.metadata ? { metadata: body.metadata } : {}),
      },
      signal
    )
    assertCurrent()
    this.releaseObservation(invocation.id)
  }

  private async handleSessionControl(invocation: ClaimedInvocation): Promise<void> {
    if (this.isClaimCancelled(invocation)) return
    const command = parseSessionControlCommand(invocation)
    if (!command) {
      await this.failInvocation(invocation, "Missing session-control command metadata")
      return
    }
    const actuator = this.delegate.sessionControl
    if (!actuator) {
      await this.failInvocation(invocation, "Session control is not available for this runtime")
      return
    }
    try {
      if (this.isClaimCancelled(invocation)) return
      switch (command.name) {
        case "stop":
          return await this.runStop(invocation, actuator)
        default: {
          if (!actuator.commands.includes(command.name)) {
            await this.failInvocation(invocation, `Unsupported session-control command: ${command.name}`)
            return
          }
          const outcome = await actuator.runCommand(command.name, command.args, {
            rootStreamId: invocation.rootStreamId,
            streamId: invocation.responseStreamId,
            sourceMessageId: invocation.sourceMessageId,
          })
          if (this.isClaimCancelled(invocation)) return
          if (!outcome.ok) {
            await this.failInvocation(invocation, outcome.message ?? "Command rejected.")
            return
          }
          const ackOutcome = (): Promise<boolean> => {
            if (outcome.message !== undefined) return this.completeReply(invocation, outcome.message)
            if (outcome.summary !== undefined) return this.completeAck(invocation, outcome.summary)
            return this.completeSilentAck(invocation)
          }
          if (outcome.handoff) {
            const parks = !outcome.handoffKeepsSessionRunning
            if (parks) {
              this.reconnectHandoff = true
              this.onHandoffReset = outcome.onHandoffReset
              await this.syncPresence()
            }
            if (this.stopped || !this.link || this.archive.detached || this.isClaimCancelled(invocation)) {
              if (parks) this.resetReconnectHandoff()
              await this.failInvocation(invocation, "Remote session changed before the command was handed off.")
              return
            }
            try {
              await outcome.handoff({
                workspaceId: invocation.workspaceId,
                invocationId: invocation.id,
                instanceId: this.config.instanceId,
                claimToken: invocation.claimToken,
              })
            } catch (error) {
              if (parks) this.resetReconnectHandoff()
              throw error
            }
            this.releaseObservation(invocation.id)
            if (parks) {
              this.reconnectResetTimer = setTimeout(() => this.resetReconnectHandoff(), RECONNECT_HANDOFF_FALLBACK_MS)
            }
            return
          }
          if (!outcome.afterAck) {
            await ackOutcome()
            await this.syncPresence()
            return
          }
          this.reconnectHandoff = true
          this.onHandoffReset = outcome.onHandoffReset
          await this.syncPresence()
          const completed = await ackOutcome()
          if (!completed || this.stopped || !this.link || this.archive.detached) {
            this.resetReconnectHandoff()
            return
          }
          try {
            await outcome.afterAck()
            this.reconnectResetTimer = setTimeout(() => this.resetReconnectHandoff(), RECONNECT_HANDOFF_FALLBACK_MS)
          } catch (error) {
            this.log(`session-control post-ack action failed: ${this.summarize(error)}`)
            this.resetReconnectHandoff()
          }
        }
      }
    } catch (error) {
      await this.failInvocation(invocation, this.summarize(error))
    }
  }

  private async runStop(invocation: ClaimedInvocation, actuator: SessionControlActuator): Promise<void> {
    const streamId = invocation.responseStreamId
    if (this.parallel && !this.routeForStream(streamId)) {
      if (streamId === this.link?.rootStreamId) return await this.stopTurnsOutsideScratchpad(invocation, actuator)
      await this.completeAck(invocation, "No turn is running in this stream.")
      return
    }
    if (!actuator.interrupt(streamId)) {
      await this.completeAck(invocation, "Could not send the interrupt (runtime control unavailable).")
      return
    }
    const hadTurn = this.inflight.size > 0
    await this.completeInterruptedTurns(this.controlStream(streamId))
    await this.completeAck(invocation, hadTurn ? "Stopped the current turn." : "Sent an interrupt to the session.")
    await this.syncPresence()
  }

  private async stopTurnsOutsideScratchpad(
    invocation: ClaimedInvocation,
    actuator: SessionControlActuator
  ): Promise<void> {
    const root = this.link?.rootStreamId
    const streams = new Set(
      [...this.inflight.values()]
        .filter((route) => route.invocation.rootStreamId !== root)
        .map((route) => route.invocation.responseStreamId)
    )
    if (streams.size === 0) {
      await this.completeAck(invocation, "No turn is running in this stream.")
      return
    }
    const interrupted = [...streams].filter((streamId) => actuator.interrupt(streamId))
    for (const streamId of interrupted) await this.completeInterruptedTurns(streamId)
    if (interrupted.length === 0) {
      await this.completeAck(invocation, "Could not send the interrupt (runtime control unavailable).")
      return
    }
    await this.completeAck(
      invocation,
      interrupted.length === 1
        ? "Stopped the turn running outside this scratchpad."
        : `Stopped ${interrupted.length} turns running outside this scratchpad.`
    )
    await this.syncPresence()
  }

  /**
   * Scoped server-side to streams with a running turn, since an unscoped claim while busy
   * would start a second turn. Claims nothing while held, never `/enqueue`d messages, and
   * nothing for a stream whose earlier messages already wait for its next turn.
   */
  private async claimForRunningTurn(): Promise<ClaimedInvocation | null> {
    if (!this.delegate.sessionControl?.steer || this.held) return null
    for (const streamId of this.inflightStreams()) {
      const waiting = this.nextTurnBacklog.get(streamId)
      if ((waiting && !this.isClaimCancelled(waiting)) || !this.openRouteForStream(streamId)) continue
      const invocation = await this.claimNext("running-turn", streamId).catch(() => null)
      if (invocation) return invocation
    }
    return null
  }

  /**
   * Only a confirmed injection binds the message to the running turn and adds a `steer`
   * step; a refusal defers it to the next turn and a throw fails it. One taken after the
   * turn closed is not redelivered, which would run it twice.
   */
  private async steerRunningTurn(invocation: ClaimedInvocation): Promise<void> {
    const { content, attachments } = await this.steerContent(invocation)
    if (this.isClaimCancelled(invocation)) return
    const route = this.openRouteForStream(invocation.responseStreamId)
    if (!route) return this.deferToNextTurn(invocation)
    let steered: boolean
    try {
      steered =
        (await this.delegate.sessionControl?.steer?.(content, invocation.responseStreamId, attachments, {
          answer: invocation.promptMarkdown.trim(),
        })) === true
    } catch (error) {
      await this.failInvocation(invocation, `Steer failed: ${this.summarize(error)}`)
      return
    }
    if (this.isClaimCancelled(invocation)) return
    if (!steered) return this.deferToNextTurn(invocation)
    if (!this.isOpen(route)) return this.completeNoResponse(invocation)
    this.bindRunningOwner(route.invocation.id, [invocation])
    const context = this.observedClaims.get(invocation.id)
    if (context?.invocation === invocation) context.steered = true
    route.touchIdleTimeout()
    await this.recordSteps(route.invocation.id, [{ stepType: "steer", content }])
  }

  /** Hold a claimed plain message for its stream's next turn; its edits install in place until then. */
  private deferToNextTurn(invocation: ClaimedInvocation): void {
    const streamId = invocation.responseStreamId
    const context = this.observedClaims.get(invocation.id)
    if (context?.invocation === invocation) context.phase = "unstarted"
    this.nextTurnBacklog.set(streamId, invocation)
    if (this.routeForStream(streamId)) return
    this.requestClaimDrain()
  }

  /** The waiting message of one stream whose turn has fully closed. */
  private takeNextTurnBacklog(stoppedStreams: Set<string>): ClaimedInvocation | undefined {
    for (const [streamId, waiting] of this.nextTurnBacklog) {
      if (stoppedStreams.has(streamId) || this.routeForStream(streamId)) continue
      this.nextTurnBacklog.delete(streamId)
      return waiting
    }
    return undefined
  }

  /** Undefined on a plaintext claim or a key race; the plaintext path then closes silently on E2E rather than failing the command. */
  private async sealSessionControlAck(
    invocation: ClaimedInvocation,
    markdown: string
  ): Promise<SealedReplyBody | undefined> {
    const ack = parseSealedAckContext(invocation.sealedAck)
    if (!ack) return undefined
    const identities = await this.bik.ensureForStream(invocation.rootStreamId)
    if (identities.length === 0) return undefined
    try {
      const sealing = await openSealedAck({ ack, identities, streamId: invocation.rootStreamId })
      return await sealReply(sealing, markdown)
    } catch {
      return undefined
    }
  }

  /** The summary lands unsealed on the command's own entry, never in the stream, so it must not quote stream content. */
  private async completeAck(invocation: ClaimedInvocation, summary: string): Promise<boolean> {
    if (this.isClaimCancelled(invocation)) return false
    const signal = this.observedClaims.get(invocation.id)?.lifecycle.signal
    try {
      await this.client.complete(
        invocation.id,
        {
          instanceId: this.config.instanceId,
          claimToken: invocation.claimToken,
          sourceRevision: invocation.sourceRevision,
          summary,
          metadata: {
            "remote.invocationId": invocation.id,
            "remote.sessionControl": "true",
          },
        },
        signal
      )
      if (signal?.aborted || this.isClaimCancelled(invocation)) return false
    } catch (error) {
      await this.failAfterTerminalWrite(invocation, error, "session-control acknowledgement")
      return false
    }
    this.releaseObservation(invocation.id)
    return true
  }

  /** Close a session-control command by posting its answer — content the user asked for, not an account of the command. */
  private async completeReply(invocation: ClaimedInvocation, markdown: string): Promise<boolean> {
    if (this.isClaimCancelled(invocation)) return false
    const signal = this.observedClaims.get(invocation.id)?.lifecycle.signal
    const sealedReply = await this.sealSessionControlAck(invocation, markdown)
    if (signal?.aborted || this.isClaimCancelled(invocation)) return false
    try {
      await this.client.complete(
        invocation.id,
        {
          instanceId: this.config.instanceId,
          claimToken: invocation.claimToken,
          sourceRevision: invocation.sourceRevision,
          ...(sealedReply ? { sealedReply } : { finalMessageMarkdown: markdown }),
          metadata: {
            "remote.invocationId": invocation.id,
            "remote.sessionControl": "true",
          },
        },
        signal
      )
      if (signal?.aborted || this.isClaimCancelled(invocation)) return false
    } catch (error) {
      if (!sealedReply && error instanceof ThreaApiError && error.code === "E2E_STREAM_PLAINTEXT_UNSUPPORTED") {
        try {
          await this.completeTurn(invocation, { noResponse: true })
          return false
        } catch (inner) {
          await this.failAfterTerminalWrite(invocation, inner, "session-control silent acknowledgement")
          return false
        }
      }
      await this.failAfterTerminalWrite(
        invocation,
        error,
        sealedReply ? "sealed session-control reply" : "session-control reply"
      )
      return false
    }
    this.releaseObservation(invocation.id)
    return true
  }

  private async completeSilentAck(invocation: ClaimedInvocation): Promise<boolean> {
    if (this.isClaimCancelled(invocation)) return false
    try {
      await this.completeTurn(invocation, {
        noResponse: true,
        metadata: { "remote.invocationId": invocation.id, "remote.sessionControl": "true" },
      })
    } catch (error) {
      await this.failAfterTerminalWrite(invocation, error, "silent session-control acknowledgement")
      return false
    }
    return true
  }

  private async completeNoResponse(invocation: ClaimedInvocation): Promise<void> {
    try {
      await this.completeTurn(invocation, {
        noResponse: true,
        metadata: {
          "remote.invocationId": invocation.id,
          "remote.steered": "true",
        },
      })
    } catch (error) {
      await this.failAfterTerminalWrite(invocation, error, "no-response completion")
    }
  }

  private async failAfterTerminalWrite(invocation: RoutedInvocation, error: unknown, operation: string): Promise<void> {
    this.log(`${operation} failed: ${this.summarize(error)}`)
    if (this.isClaimCancelled(invocation)) return
    if (error instanceof ThreaApiError && error.status === 409 && error.code === "INVOCATION_INPUT_STALE") {
      this.releaseObservation(invocation.id)
      return
    }
    await this.failInvocation(invocation, `Could not persist ${operation}.`)
  }

  private async failInvocation(invocation: RoutedInvocation, errorMessage: string): Promise<void> {
    if (this.isClaimCancelled(invocation)) return
    await this.failFencedInvocation(invocation, errorMessage)
    this.releaseObservation(invocation.id)
  }

  /** Closes the turns an interrupt aborted, so none idle-hangs; nothing is posted, the /stop carries its own account. */
  private async completeInterruptedTurns(streamId?: string): Promise<void> {
    const routes = this.controlRoutes(streamId)
    const interrupted = new Set(routes.map((route) => route.invocation.id))
    const withdrawals = this.abandonPendingDecisions(
      (decision) => !!decision.requesterInvocationId && interrupted.has(decision.requesterInvocationId)
    )
    const closes = routes.map((route) => {
      route.revoke()
      if (route.state === "open") route.beginClosing()
      if (this.activeTurnStream === route.invocation.responseStreamId) this.activeTurnStream = undefined
      const generation = route.generation
      const task = route.enqueue(async () => {
        if (this.stopped || generation !== this.lifecycle || route.state === "closed") return
        try {
          await this.completeTurn(route.invocation, {
            noResponse: true,
            metadata: { "remote.invocationId": route.invocation.id, "remote.interrupted": "true" },
            signal: route.execution.signal,
          })
          route.markClosed()
          await this.completeContributors(route)
        } catch (error) {
          await this.failAfterTerminalWrite(route.invocation, error, "interrupted-turn completion")
          await this.failContributors(route, "The owning turn could not be closed after interruption.")
        } finally {
          if (generation === this.lifecycle && this.inflight.get(route.invocation.id) === route) {
            this.inflight.delete(route.invocation.id)
          }
        }
      })
      return route.trackClosing(task)
    })
    await Promise.all([...closes, withdrawals])
  }

  /** The prompt + history the runtime reads, with any downloaded attachments appended as a manifest. */
  private async buildTurnContent(
    invocation: ClaimedInvocation,
    options: { strictAttachments?: boolean; signal?: AbortSignal } = {}
  ): Promise<TurnInput> {
    return turnInput(
      formatInvocationContent(invocation, { messageIds: this.reactionsEnabled }),
      await this.inboundAttachments(invocation, options)
    )
  }

  /** The prompt plus its own attachments' manifest; the running turn already has the history. */
  private async steerContent(
    invocation: ClaimedInvocation,
    options: { strictAttachments?: boolean; signal?: AbortSignal } = {}
  ): Promise<TurnInput> {
    return turnInput(
      formatSourcePrompt(invocation, this.reactionsEnabled),
      await this.inboundAttachments(invocation, { ...options, sourceOnly: true })
    )
  }

  /** `sourceOnly` skips the history messages' attachments. */
  private async inboundAttachments(
    invocation: ClaimedInvocation,
    options: { strictAttachments?: boolean; signal?: AbortSignal; sourceOnly?: boolean } = {}
  ): Promise<InboundAttachments> {
    const none: InboundAttachments = { downloaded: [], oversized: [] }
    if (options.signal?.aborted) throw options.signal.reason
    if (invocation.trigger === "reaction") return none
    if (invocation.sealing) {
      const refs = invocation.sealedAttachments
      if (!refs) return none
      try {
        const downloaded = await downloadSealedInboundAttachments(this.client, {
          refs: selectSealedInboundRefs(refs.prompt, options.sourceOnly ? [] : refs.history),
          invocationId: invocation.id,
          cwd: process.cwd(),
          log: this.log,
          strict: options.strictAttachments,
          signal: options.signal,
        })
        if (options.signal?.aborted) throw options.signal.reason
        return { downloaded, oversized: [] }
      } catch (error) {
        if (options.strictAttachments || options.signal?.aborted) throw error
        this.log(`sealed inbound attachment fetch failed: ${this.summarize(error)}`)
        return none
      }
    }
    try {
      const inbound = await downloadInboundAttachments(this.client, {
        streamId: invocation.activeStreamId,
        sourceMessageId: invocation.sourceMessageId,
        contextMessageIds: options.sourceOnly
          ? []
          : (invocation.context?.messages ?? []).map((message) => message.messageId),
        invocationId: invocation.id,
        cwd: process.cwd(),
        scanLimit: ATTACHMENT_SCAN_LIMIT,
        log: this.log,
        strict: options.strictAttachments,
        signal: options.signal,
      })
      if (options.signal?.aborted) throw options.signal.reason
      return inbound
    } catch (error) {
      if (options.strictAttachments || options.signal?.aborted) throw error
      this.log(`inbound attachment scan failed: ${this.summarize(error)}`)
      return none
    }
  }

  private route(invocationId: string): TurnRoute | undefined {
    return this.inflight.get(invocationId) ?? this.completed.get(invocationId)
  }

  private registerTurn(invocation: RoutedInvocation, contributors: ClaimedInvocation[] = []): TurnRoute {
    const existing = this.inflight.get(invocation.id)
    if (existing) return existing
    const route = new TurnRoute({
      invocation,
      contributors,
      order: (this.nextRouteOrder += 1),
      generation: this.lifecycle,
      idleTimeoutMs: this.config.idleTimeoutMs,
      onIdleDeadline: (target, generation) => void this.onReplyTimeout(target, generation),
    })
    route.armIdleTimeout()
    this.inflight.set(invocation.id, route)
    return route
  }

  private revokedResult(route: TurnRoute): SendResult {
    return {
      ok: false,
      retryable: false,
      message: `Request ${route.invocation.id} is no longer routable — this session stopped speaking for its stream.`,
    }
  }

  private async postTurnMessage(
    route: TurnRoute,
    intent: PostIntent,
    metadata: Record<string, unknown>
  ): Promise<void> {
    const seq = route.claimSeq(intent.retry)
    const sealing = route.invocation.sealing
    const sourceRevision = route.invocation.sourceRevision
    let prepared = intent.retry
    if (!prepared) {
      if (sealing) {
        const uploaded = await uploadSealedReplyAttachments(this.client, intent.text, process.cwd())
        const body = await sealReply(
          sealing,
          uploaded.markdown.trim(),
          uploaded.refs.length > 0 ? { attachmentRefs: uploaded.refs } : undefined
        )
        prepared = {
          kind: "sealed",
          seq,
          text: intent.text,
          ...(intent.retryKey === undefined ? {} : { retryKey: intent.retryKey }),
          body,
          attachmentIds: uploaded.attachmentIds,
        }
      } else {
        const { markdown } = await uploadReplyAttachments(this.client, intent.text, process.cwd())
        prepared = {
          kind: "plaintext",
          seq,
          text: intent.text,
          ...(intent.retryKey === undefined ? {} : { retryKey: intent.retryKey }),
          body: {
            instanceId: this.config.instanceId,
            content: markdown,
            clientMessageId: intent.retryKey ?? `remote-send-${route.invocation.id}-${seq}`,
            metadata,
          },
        }
      }
    }
    if (!prepared) throw new Error("post preparation produced no body")
    if (route.isFenced(this.lifecycle)) {
      throw new RouteRevokedError(this.revokedResult(route).message)
    }
    if (!this.isOutputCurrent(route.invocation, sourceRevision)) {
      throw new StaleInputError("invocation input changed while the post was being prepared")
    }
    try {
      if (prepared.kind === "sealed") {
        await this.client.sendSealedMessage(route.invocation.id, sealing!.callbackToken, {
          ...prepared.body,
          ...(prepared.attachmentIds.length > 0 && { attachmentIds: prepared.attachmentIds }),
        })
      } else {
        await this.client.sendInvocationMessage(route.invocation.id, {
          ...prepared.body,
          claimToken: route.invocation.claimToken,
        })
      }
    } catch (error) {
      route.rememberFailedPost(seq, prepared, this.lifecycle)
      throw error
    }
    route.recordLandedPost(seq, prepared)
  }

  private async writeRouteMessage(
    route: TurnRoute,
    intent: PostIntent,
    metadata: Record<string, unknown>
  ): Promise<void> {
    try {
      await this.postTurnMessage(route, intent, metadata)
    } catch (error) {
      await this.terminalizeRouteWrite(route, error)
      throw error
    }
  }

  /** An empty reply, or one holding only the no-response sentinel, closes as `noResponse`; a sentinel trailing real content is dropped. */
  private async prepareReply(route: TurnRoute, text: string): Promise<PreparedClose> {
    const sealing = route.invocation.sealing
    const sourceRevision = route.invocation.sourceRevision
    const body = withoutNoResponse(text)
    if (sealing) {
      const { markdown, refs, attachmentIds } = await uploadSealedReplyAttachments(this.client, body, process.cwd())
      const spoken = markdown.trim()
      const reply =
        spoken.length > 0 || refs.length > 0
          ? await sealReply(sealing, spoken, refs.length > 0 ? { attachmentRefs: refs } : undefined)
          : undefined
      return {
        reason: "reply",
        sourceText: text,
        wire: {
          kind: "sealed",
          callbackToken: sealing.callbackToken,
          body:
            reply === undefined
              ? { noResponse: true, sourceRevision }
              : { sourceRevision, reply: { ...reply, ...(attachmentIds.length > 0 && { attachmentIds }) } },
        },
      }
    }
    const { markdown, uploaded } = await uploadReplyAttachments(this.client, body, process.cwd())
    const attachmentIds = uploaded.map((attachment) => attachment.id)
    return {
      reason: "reply",
      sourceText: text,
      wire: {
        kind: "plaintext",
        body: {
          instanceId: this.config.instanceId,
          claimToken: route.invocation.claimToken,
          sourceRevision,
          ...(markdown.trim().length > 0 ? { finalMessageMarkdown: markdown } : { noResponse: true as const }),
          metadata: {
            "remote.invocationId": route.invocation.id,
            "remote.instanceId": this.config.instanceId,
            ...(attachmentIds.length > 0 && { "remote.attachmentIds": attachmentIds.join(",") }),
          },
        },
      },
    }
  }

  private async prepareTimeout(route: TurnRoute): Promise<PreparedClose> {
    const note = "_This Threa request closed without a reply._"
    const noResponse = route.sentCount > 0
    const sealing = route.invocation.sealing
    const sourceRevision = route.invocation.sourceRevision
    if (sealing) {
      return {
        reason: "timeout",
        wire: {
          kind: "sealed",
          callbackToken: sealing.callbackToken,
          body: noResponse
            ? { noResponse: true, sourceRevision }
            : { sourceRevision, reply: await sealReply(sealing, note) },
        },
      }
    }
    return {
      reason: "timeout",
      wire: {
        kind: "plaintext",
        body: {
          instanceId: this.config.instanceId,
          claimToken: route.invocation.claimToken,
          sourceRevision,
          ...(noResponse ? { noResponse: true as const } : { finalMessageMarkdown: note }),
          metadata: { "remote.invocationId": route.invocation.id, "remote.timedOut": "true" },
        },
      },
    }
  }

  private async postPreparedClose(route: TurnRoute, prepared: PreparedClose): Promise<void> {
    if (route.isFenced(this.lifecycle)) throw new RouteRevokedError("route revoked")
    if (prepared.wire.kind === "sealed") {
      await this.client.completeSealed(
        route.invocation.id,
        prepared.wire.callbackToken,
        prepared.wire.body,
        route.execution.signal
      )
      return
    }
    await this.client.complete(route.invocation.id, prepared.wire.body, route.execution.signal)
  }

  private async settleClosed(route: TurnRoute, replyText?: string): Promise<void> {
    const invocationId = route.invocation.id
    route.settleClosed(replyText)
    this.inflight.delete(invocationId)
    if (route.isFenced(this.lifecycle)) return
    this.completed.delete(invocationId)
    this.completed.set(invocationId, route)
    for (const oldest of this.completed.keys()) {
      if (this.completed.size <= COMPLETED_TURN_MEMORY) break
      this.completed.delete(oldest)
    }
    if (this.activeTurnStream === route.invocation.responseStreamId) this.activeTurnStream = undefined
    await this.syncPresence()
    this.requestClaimDrain()
  }

  private async reopenAfterFailedCompletion(route: TurnRoute, prepared: PreparedClose | undefined): Promise<void> {
    if (route.isFenced(this.lifecycle)) {
      route.reopen(undefined)
      return
    }
    route.reopen(prepared)
    route.armIdleTimeout()
    this.inflight.set(route.invocation.id, route)
    await this.syncPresence()
  }

  private touchCompleted(invocationId: string, record: TurnRoute): void {
    if (!this.completed.delete(invocationId)) return
    this.completed.set(invocationId, record)
  }

  private async terminalizeRouteWrite(route: TurnRoute, error: unknown): Promise<boolean> {
    if (!isTerminalPostError(error)) return false
    if (!route.terminal) await this.evictTerminalRoute(route)
    return true
  }

  private terminalWriteResult(invocationId: string, kind: "message" | "reply", error: unknown): SendResult {
    return {
      ok: false,
      retryable: false,
      message: `Threa rejected the ${kind} for request ${invocationId}: ${this.summarize(error)}.`,
    }
  }

  private terminalResult(invocationId: string, kind: "send" | "reply", text: string): SendResult {
    const tombstone = this.terminalReplies.get(invocationId)
    if (kind === "reply" && tombstone?.replyDigest === this.replyDigest(text)) return { ok: true, message: "sent" }
    return {
      ok: false,
      retryable: false,
      message: `Threa refused further messages for request ${invocationId} — it is closed and no longer accepts follow-ups.`,
    }
  }

  /** Drop write credentials but retain a digest for exact final-reply idempotency. */
  private async evictTerminalRoute(route: TurnRoute): Promise<void> {
    const invocationId = route.invocation.id
    route.markTerminal()
    this.releaseObservation(invocationId)
    this.inflight.delete(invocationId)
    this.completed.delete(invocationId)
    const newerRouteOwnsStream = [...this.inflight.values()].some(
      (candidate) =>
        candidate.order > route.order &&
        !candidate.revoked &&
        candidate.invocation.responseStreamId === route.invocation.responseStreamId
    )
    if (this.activeTurnStream === route.invocation.responseStreamId && !newerRouteOwnsStream) {
      this.activeTurnStream = undefined
    }
    this.terminalReplies.delete(invocationId)
    this.terminalReplies.set(invocationId, {
      ...(route.replyText === undefined ? {} : { replyDigest: this.replyDigest(route.replyText) }),
    })
    for (const oldest of this.terminalReplies.keys()) {
      if (this.terminalReplies.size <= COMPLETED_TURN_MEMORY) break
      this.terminalReplies.delete(oldest)
    }
    await this.syncPresence()
    this.requestClaimDrain()
  }

  private async postThroughClosed(route: TurnRoute, kind: "send" | "reply", intent: PostIntent): Promise<SendResult> {
    const invocationId = route.invocation.id
    if (kind === "reply" && route.replyText === intent.text) {
      this.touchCompleted(invocationId, route)
      return { ok: true, message: "sent" }
    }
    if (route.terminal) return this.terminalResult(invocationId, kind, intent.text)
    if (intent.text.trim().length === 0 || isNoResponse(intent.text)) {
      return {
        ok: false,
        retryable: false,
        message: `Request ${invocationId} had already closed, and an empty ${kind} has nothing to post as a follow-up.`,
      }
    }
    try {
      await this.writeRouteMessage(route, intent, {
        "remote.invocationId": invocationId,
        "remote.followUp": "true",
      })
    } catch (error) {
      if (error instanceof RouteRevokedError) return this.revokedResult(route)
      if (isTerminalPostError(error)) return this.terminalWriteResult(invocationId, "message", error)
      return { ok: false, message: `Failed to post message to Threa: ${this.summarize(error)}`, retryable: true }
    }
    if (kind === "reply") route.replyText = intent.text
    this.touchCompleted(invocationId, route)
    return {
      ok: true,
      message: `Posted as a follow-up message — request ${invocationId} had already closed, and stays closed.`,
    }
  }

  async sendInterim(invocationId: string, text: string): Promise<SendResult> {
    const route = this.route(invocationId)
    if (!route) {
      if (this.terminalReplies.has(invocationId)) return this.terminalResult(invocationId, "send", text)
      return {
        ok: false,
        retryable: false,
        message: `No open request with invocation_id ${invocationId} — interim messages need an open request (it may have been answered or closed).`,
      }
    }
    if (text.trim().length === 0 || isNoResponse(text)) {
      return { ok: false, retryable: false, message: "An interim message needs content — nothing was posted." }
    }
    const intent = route.snapshotIntent(text)
    return route.enqueue(() => this.runSend(route, intent))
  }

  private async runSend(route: TurnRoute, intent: PostIntent): Promise<SendResult> {
    if (route.terminal) return this.terminalResult(route.invocation.id, "send", intent.text)
    if (route.revoked) return this.revokedResult(route)
    if (route.state === "closed") return this.postThroughClosed(route, "send", intent)
    if (this.observedClaims.get(route.invocation.id)?.updateInProgress) {
      return { ok: false, message: "Input update is still in progress; retry this send.", retryable: true }
    }
    const sourceRevision = route.invocation.sourceRevision
    try {
      await this.writeRouteMessage(route, intent, {
        "remote.invocationId": route.invocation.id,
        "remote.interim": "true",
      })
    } catch (error) {
      if (error instanceof RouteRevokedError) return this.revokedResult(route)
      if (error instanceof StaleInputError) {
        return {
          ok: false,
          message: "Input changed while preparing this send; retry on the current turn.",
          retryable: true,
        }
      }
      if (isTerminalPostError(error)) return this.terminalWriteResult(route.invocation.id, "message", error)
      return { ok: false, message: `Failed to post message to Threa: ${this.summarize(error)}`, retryable: true }
    }
    if (!this.isOutputCurrent(route.invocation, sourceRevision)) {
      return {
        ok: false,
        message: `Message post raced a source update for ${route.invocation.id}; do not treat it as current-turn output.`,
      }
    }
    route.touchIdleTimeout()
    return { ok: true, message: "sent" }
  }

  async reply(invocationId: string, text: string): Promise<SendResult> {
    const route = this.route(invocationId)
    if (!route) {
      if (this.terminalReplies.has(invocationId)) return this.terminalResult(invocationId, "reply", text)
      return {
        ok: false,
        retryable: false,
        message: `No open request with invocation_id ${invocationId} (already answered, expired, or unknown).`,
      }
    }
    const intent = route.snapshotIntent(text)
    return route.enqueue(() => this.runReply(route, intent))
  }

  private async runReply(route: TurnRoute, intent: PostIntent): Promise<SendResult> {
    if (route.state === "closed" && route.replyText === intent.text) return { ok: true, message: "sent" }
    if (route.terminal) return this.terminalResult(route.invocation.id, "reply", intent.text)
    if (route.revoked) return this.revokedResult(route)
    if (route.state === "closed") return this.postThroughClosed(route, "reply", intent)
    if (this.observedClaims.get(route.invocation.id)?.updateInProgress) {
      return { ok: false, message: "Input update is still in progress; retry this reply.", retryable: true }
    }
    if (route.prepared && (route.prepared.reason === "timeout" || route.prepared.sourceText !== intent.text)) {
      const resolved = await this.closeWith(route, route.prepared)
      if (!resolved.ok) {
        return {
          ok: false,
          retryable: resolved.retryable ?? false,
          message: `The earlier close for request ${route.invocation.id} has not landed yet, so it still owns the close: ${resolved.message}`,
        }
      }
      const followUp = await this.postThroughClosed(route, "reply", intent)
      return resolved.closedTurn ? { ...followUp, closedTurn: true } : followUp
    }
    return this.closeWith(route, route.prepared ?? { kind: "reply", text: intent.text })
  }

  private closeWith(route: TurnRoute, source: PreparedClose | CloseRequest): Promise<SendResult> {
    route.beginClosing()
    return route.trackClosing(this.runCompletion(route, source))
  }

  private async runCompletion(route: TurnRoute, source: PreparedClose | CloseRequest): Promise<SendResult> {
    const sourceRevision = route.invocation.sourceRevision
    let prepared: PreparedClose
    if ("wire" in source) {
      prepared = source
    } else {
      try {
        prepared =
          source.kind === "reply" ? await this.prepareReply(route, source.text) : await this.prepareTimeout(route)
      } catch (error) {
        await this.reopenAfterFailedCompletion(route, undefined)
        if (route.revoked) return this.revokedResult(route)
        return {
          ok: false,
          message: `Failed to post reply to Threa (will stay open for retry): ${this.summarize(error)}`,
          retryable: true,
        }
      }
    }
    if (!this.isOutputCurrent(route.invocation, sourceRevision)) return this.closeStaleReply(route)
    route.prepared = prepared
    try {
      await this.postPreparedClose(route, prepared)
    } catch (error) {
      if (this.isClaimCancelled(route.invocation)) return this.closeStaleReply(route)
      if (error instanceof ThreaApiError && error.status === 409 && error.code === "INVOCATION_INPUT_STALE") {
        this.releaseObservation(route.invocation.id)
        await this.failContributors(route, "The owning turn input became stale during completion.")
        return this.closeStaleReply(route)
      }
      if (await this.terminalizeRouteWrite(route, error)) {
        return this.terminalWriteResult(route.invocation.id, "reply", error)
      }
      await this.reopenAfterFailedCompletion(route, prepared)
      if (error instanceof RouteRevokedError || route.revoked) return this.revokedResult(route)
      return {
        ok: false,
        message: `Failed to post reply to Threa (will stay open for retry): ${this.summarize(error)}`,
        retryable: true,
      }
    }
    this.releaseObservation(route.invocation.id)
    await this.completeContributors(route)
    await this.settleClosed(route, prepared.reason === "reply" ? prepared.sourceText : undefined)
    return { ok: true, message: "sent", closedTurn: true }
  }

  private async closeStaleReply(route: TurnRoute): Promise<SendResult> {
    route.revoke()
    if (this.inflight.get(route.invocation.id) === route) this.inflight.delete(route.invocation.id)
    if (this.activeTurnStream === route.invocation.responseStreamId) this.activeTurnStream = undefined
    await this.syncPresence()
    this.requestClaimDrain()
    return { ok: false, message: `Request ${route.invocation.id} is closed; its source changed.` }
  }

  /**
   * Close a turn the runtime finished without calling `reply`. Pass `finalText` only when
   * no post already carries it:
   *
   * | `finalText` | turn posted | close                                  |
   * | ----------- | ----------- | -------------------------------------- |
   * | non-blank   | any         | `finalText` becomes the reply          |
   * | blank       | nothing     | the no-reply note                      |
   * | blank       | something   | silent; the posted messages stand      |
   */
  async endTurn(invocationId: string, finalText?: string): Promise<SendResult> {
    const route = this.route(invocationId)
    if (!route) {
      return { ok: false, retryable: false, message: `No open request with invocation_id ${invocationId}.` }
    }
    return route.enqueue(() => this.runEndTurn(route, finalText))
  }

  private async runEndTurn(route: TurnRoute, finalText: string | undefined): Promise<SendResult> {
    if (route.terminal || !this.isOpen(route)) {
      return { ok: false, retryable: false, message: `Request ${route.invocation.id} is already closed.` }
    }
    if (this.observedClaims.get(route.invocation.id)?.updateInProgress) {
      return { ok: false, message: "Input update is still in progress; the turn stays open.", retryable: true }
    }
    if (finalText?.trim()) return this.runReply(route, route.snapshotIntent(finalText))
    return this.closeUnanswered(route)
  }

  /** Close a turn the agent never answered: a pending prepared close wins, else the no-reply close. */
  private closeUnanswered(route: TurnRoute): Promise<SendResult> {
    return this.closeWith(route, route.prepared ?? { kind: "timeout" })
  }

  /**
   * Nothing is posted; the invocation carries the reason, presence frees up and the next
   * claim drain runs. A shutdown mid-fail awaits it rather than failing the turn twice.
   * @returns false when this session holds no open route for the id.
   */
  async failTurn(invocationId: string, errorMessage: string): Promise<boolean> {
    const route = this.route(invocationId)
    if (!route) return false
    return route.enqueue(() =>
      route.trackClosing(
        (async () => {
          if (route.state === "closed" || route.terminal) return false
          route.beginClosing()
          await this.failContributors(route, errorMessage)
          await this.failInvocation(route.invocation, errorMessage)
          route.markClosed()
          this.clearInflight(invocationId)
          if (this.activeTurnStream === route.invocation.responseStreamId) this.activeTurnStream = undefined
          await this.syncPresence()
          this.requestClaimDrain()
          return true
        })()
      )
    )
  }

  /**
   * Frames ship verbatim, so pass them already redacted; on a sealed turn each is sealed
   * under the stream key. A failed frame is logged and dropped, never retried.
   * @returns false once the invocation takes no more work (answered, expired, superseded
   * or completing): a tailer's stop signal.
   */
  async recordSteps(invocationId: string, frames: StepFrame[], statusText?: string): Promise<boolean> {
    const entry = this.openRoute(invocationId)
    if (!entry) return false
    if (this.observedClaims.get(invocationId)?.updateInProgress) return true
    for (let start = 0; start < frames.length; start += MAX_STEP_FRAMES_PER_CALL) {
      const chunk = frames.slice(start, start + MAX_STEP_FRAMES_PER_CALL)
      const sourceRevision = entry.invocation.sourceRevision
      let accepted = false
      if (entry.invocation.sealing) {
        const sealing = entry.invocation.sealing
        const finished = chunk.filter((frame) => frame.phase !== "started")
        if (finished.length === 0) continue
        try {
          const sealedFrames = await Promise.all(
            finished.map((frame) =>
              sealStep(
                sealing,
                frame.stepType,
                frame.content,
                frame.durationMs !== undefined ? { durationMs: frame.durationMs } : undefined
              )
            )
          )
          if (!this.isOutputCurrent(entry.invocation, sourceRevision)) return this.inflight.has(invocationId)
          accepted = await this.transport.recordSealedSteps(invocationId, sealing.callbackToken, sealedFrames)
        } catch (error) {
          this.log(`recordSteps (sealed) failed: ${this.summarize(error)}`)
        }
      } else {
        if (!this.isOutputCurrent(entry.invocation, sourceRevision)) return this.inflight.has(invocationId)
        try {
          accepted = await this.transport.recordSteps(
            invocationId,
            entry.invocation.claimToken,
            chunk,
            statusText ?? this.runtime.busyStatusText
          )
        } catch (error) {
          this.log(`recordSteps failed: ${this.summarize(error)}`)
        }
      }
      if (!this.openRoute(invocationId)) return false
      if (accepted && this.isOutputCurrent(entry.invocation, sourceRevision)) entry.touchIdleTimeout()
    }
    return true
  }

  async postToInvocation(
    invocationId: string,
    body: { content: string; clientMessageId?: string; metadata?: Record<string, unknown> }
  ): Promise<void> {
    const route = this.route(invocationId)
    if (!route) throw this.routeUnavailableError(invocationId)
    await this.postRouteOwnedMessage(route, body)
  }

  async postToStream(
    streamId: string,
    body: { content: string; clientMessageId?: string; metadata?: Record<string, unknown> }
  ): Promise<void> {
    const route = this.routeForStream(streamId)
    if (route) {
      await this.postRouteOwnedMessage(route, body)
      return
    }
    if (hasReplyAttachments(body.content) && (await this.client.getStream(streamId)).e2eEnabled) {
      throw new ThreaApiError(
        `Stream ${streamId} is end-to-end encrypted; a post outside a turn can't be sealed.`,
        400,
        "E2E_STREAM_REQUIRES_CIPHERTEXT"
      )
    }
    const { markdown } = await uploadReplyAttachments(this.client, body.content, process.cwd())
    await this.client.sendMessage(streamId, { ...body, content: markdown })
  }

  private async postRouteOwnedMessage(
    route: TurnRoute,
    body: { content: string; clientMessageId?: string; metadata?: Record<string, unknown> }
  ): Promise<void> {
    const intent = route.snapshotIntent(body.content, body.clientMessageId)
    await route.enqueue(async () => {
      if (route.terminal) throw this.routeUnavailableError(route.invocation.id)
      if (route.revoked) throw new RouteRevokedError(this.revokedResult(route).message)
      await this.writeRouteMessage(route, intent, {
        "remote.invocationId": route.invocation.id,
        ...body.metadata,
      })
      if (route.state === "closed") this.touchCompleted(route.invocation.id, route)
    })
  }

  private routeUnavailableError(invocationId: string): Error {
    if (this.terminalReplies.has(invocationId)) {
      return new Error(`Threa refused further messages for request ${invocationId}; its route is terminal.`)
    }
    return new Error(`No routable request with invocation_id ${invocationId} exists in this session.`)
  }

  /** Its own stream in parallel mode; undefined (every stream) in serial mode. */
  private controlStream(streamId: string): string | undefined {
    return this.parallel ? streamId : undefined
  }

  private controlRoutes(streamId: string | undefined): TurnRoute[] {
    const routes = [...this.inflight.values()]
    const scope = streamId === undefined ? undefined : this.controlStream(streamId)
    return scope === undefined ? routes : routes.filter((route) => route.invocation.responseStreamId === scope)
  }

  private routeForStream(streamId: string): TurnRoute | undefined {
    let closing: TurnRoute | undefined
    for (const route of this.inflight.values()) {
      if (route.invocation.responseStreamId !== streamId) continue
      if (route.state === "open") return route
      closing ??= route
    }
    return closing
  }

  private openRouteForStream(streamId: string): TurnRoute | undefined {
    for (const route of this.inflight.values()) {
      if (route.invocation.responseStreamId === streamId && this.isOpen(route)) return route
    }
    return undefined
  }

  private openRoute(invocationId: string): TurnRoute | undefined {
    const route = this.inflight.get(invocationId)
    return route && this.isOpen(route) ? route : undefined
  }

  private isOpen(route: TurnRoute): boolean {
    return route.state === "open" && !route.revoked
  }

  /** Whether this session still holds the invocation open (not yet replied, timed out, or superseded). */
  isInflight(invocationId: string): boolean {
    return this.openRoute(invocationId) !== undefined
  }

  /** A runtime hold (`sessionControl.isHeld`) ended: claim the messages it kept waiting instead of waiting for the next poll. */
  claimWaiting(): void {
    this.requestClaimDrain()
  }

  /** Reset idle timeouts for every in-flight turn in a stream (a pending approval is a sign of life). */
  keepAlive(streamId: string): void {
    for (const entry of this.inflight.values()) {
      if (entry.state === "open" && entry.invocation.responseStreamId === streamId) entry.touchIdleTimeout()
    }
  }

  async react(input: { emoji: string; messageId: string; remove?: boolean }): Promise<void> {
    await this.client.setReaction(input.messageId, input.emoji, !input.remove)
  }

  /** The stream a call acts on: the named one, else the only in-flight turn's, else the active turn's. Throws `ambiguous` when several run. */
  private actingStream(streamId: string | undefined, ambiguous: string): string | undefined {
    if (streamId) return streamId
    if (this.parallel && this.inflightStreams().size > 1) throw new Error(ambiguous)
    return (this.parallel ? [...this.inflightStreams()][0] : undefined) ?? this.activeTurnStream
  }

  /**
   * Opens a decision card and resolves when it is answered, cancelled or expired.
   * @throws `DecisionAbandonedError` when the session tears down first, an `AbortError` when `opts.signal` aborts.
   */
  async requestDecision(input: DecisionRequestInput, opts: { signal?: AbortSignal } = {}): Promise<DecisionOutcome> {
    const streamId =
      this.actingStream(
        input.streamId,
        "Cannot open a decision: turns are running in several streams; pass streamId."
      ) ?? this.link?.rootStreamId
    if (!streamId) throw new Error("Cannot open a decision: this session has no active turn and no linked scratchpad.")
    const route = this.routeForStream(streamId)
    const invocationId = input.invocationId ?? route?.invocation.id
    const sealing = route?.invocation.sealing
    const question = sealing
      ? await this.sealedDecisionQuestion(streamId, input, sealing)
      : {
          title: input.title,
          ...(input.body ? { bodyMarkdown: input.body } : {}),
          options: input.options,
        }
    const decision = await this.client.requestDecision(streamId, {
      ...question,
      ...(input.allowNote === undefined ? {} : { allowNote: input.allowNote }),
      ...(input.externalRef ? { externalRef: input.externalRef } : {}),
      ...(input.expiresInMs === undefined ? {} : { expiresInMs: input.expiresInMs }),
      runtimeSessionId: this.config.runtimeSessionId,
      ...(invocationId ? { invocationId } : {}),
    })
    if (decision.status !== "open") {
      return this.outcomeFor(decision, await this.decisionNote(decision, sealing))
    }
    if (this.stopped) {
      void this.cancelDecision(decision.id).catch(() => {})
      throw new DecisionAbandonedError(decision.id)
    }
    const promise = new Promise<DecisionOutcome>((resolve, reject) => {
      this.pendingDecisions.set(decision.id, { decision, ...(sealing ? { sealing } : {}), resolve, reject })
    })
    const abort = () => {
      if (!this.pendingDecisions.has(decision.id)) return
      this.failDecision(decision.id, decisionAbortError(decision.id))
      void this.cancelDecision(decision.id).catch((error) =>
        this.log(`decision ${decision.id} cancel-on-abort failed: ${this.summarize(error)}`)
      )
    }
    if (opts.signal?.aborted) abort()
    else opts.signal?.addEventListener("abort", abort, { once: true })
    this.keepTurnAliveForDecisions()
    this.scheduleDecisionPoll()
    try {
      return await promise
    } finally {
      opts.signal?.removeEventListener("abort", abort)
    }
  }

  /** Withdraw a decision this session opened (also settles a local awaiter through the push/poll). */
  async cancelDecision(decisionId: string): Promise<void> {
    await this.client.cancelDecision(decisionId)
  }

  /**
   * Title, body and option labels travel sealed, leaving the server only ids and tones.
   * The AAD binds the card's stream (not the key's root, on a thread) and a locally
   * minted id, since the seal precedes the row.
   */
  private async sealedDecisionQuestion(
    streamId: string,
    input: DecisionRequestInput,
    sealing: SealingState
  ): Promise<Pick<CreateDecisionRequestBody, "options" | "decisionId" | "sealed">> {
    if (!this.botId) {
      throw new Error("Cannot seal a decision: the bot plane never said which bot this session speaks as.")
    }
    const sealed = await sealDecision(
      sealing,
      { streamId, requesterBotId: this.botId },
      {
        title: input.title,
        ...(input.body ? { bodyMarkdown: input.body } : {}),
        optionLabels: Object.fromEntries(input.options.map((option) => [option.id, option.label ?? option.id])),
      }
    )
    return {
      options: input.options.map((option) => ({ id: option.id, tone: option.tone })),
      decisionId: sealed.decisionId,
      sealed: { ciphertext: sealed.ciphertext, envelope: sealed.envelope },
    }
  }

  /** A sealed note that will not open yields null, so the readable answer still settles the decision. */
  private async decisionNote(decision: DecisionRequest, sealing: SealingState | undefined): Promise<string | null> {
    const resolution = decision.resolution
    if (!resolution?.noteCiphertext || !resolution.noteEnvelope) return resolution?.note ?? null
    if (!sealing || !resolution.decidedBy) {
      this.log(`decision ${decision.id} carries a sealed note this session has no way to open`)
      return null
    }
    const opened = await openSealedDecisionNote(sealing, {
      streamId: decision.streamId,
      decisionId: decision.id,
      decidedBy: resolution.decidedBy,
      ciphertext: resolution.noteCiphertext,
      envelope: resolution.noteEnvelope,
    })
    if (opened === null) this.log(`decision ${decision.id} sealed note did not open`)
    return opened
  }

  private outcomeFor(decision: DecisionRequest, note: string | null): DecisionOutcome {
    if (decision.status === "resolved") {
      const optionId = decision.resolution?.optionId
      if (!optionId) throw new Error(`Decision ${decision.id} resolved without an option id.`)
      return { status: "resolved", optionId, note, decision }
    }
    return { status: decision.status === "expired" ? "expired" : "cancelled", decision }
  }

  /** A `decision:resolved`/`decision:cancelled` push for a decision this session is awaiting. */
  private handleDecisionPush(payload: BotDecisionPayload): void {
    if (!payload || typeof payload !== "object") return
    const pending = this.pendingDecisions.get(payload.decisionId)
    if (!pending) return
    if (payload.runtimeSessionId !== this.config.runtimeSessionId) return
    void this.settleDecision({
      ...pending.decision,
      status: payload.status,
      version: payload.version,
      ...(payload.status === "resolved" && payload.optionId
        ? {
            resolution: {
              optionId: payload.optionId,
              ...(payload.note === null ? {} : { note: payload.note }),
              ...(payload.noteCiphertext && payload.noteEnvelope
                ? { noteCiphertext: payload.noteCiphertext, noteEnvelope: payload.noteEnvelope }
                : {}),
              ...(payload.decidedBy === null ? {} : { decidedBy: payload.decidedBy }),
            },
          }
        : {}),
    })
  }

  private async settleDecision(decision: DecisionRequest): Promise<void> {
    const pending = this.pendingDecisions.get(decision.id)
    if (!pending) return
    this.pendingDecisions.delete(decision.id)
    this.stopDecisionPollWhenIdle()
    try {
      pending.resolve(this.outcomeFor(decision, await this.decisionNote(decision, pending.sealing)))
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private failDecision(decisionId: string, error: Error): void {
    const pending = this.pendingDecisions.get(decisionId)
    if (!pending) return
    this.pendingDecisions.delete(decisionId)
    this.stopDecisionPollWhenIdle()
    pending.reject(error)
  }

  /** A pending decision is a sign of life for the turn that is blocked on it. */
  private keepTurnAliveForDecisions(): void {
    for (const streamId of new Set([...this.pendingDecisions.values()].map((pending) => pending.decision.streamId))) {
      this.keepAlive(streamId)
    }
  }

  /** Replaces any pending tick. Capped at half the idle timeout, since this poll also keeps a card-blocked turn alive. */
  private scheduleDecisionPoll(delayMs?: number): void {
    if (this.decisionPollTimer) clearTimeout(this.decisionPollTimer)
    this.decisionPollTimer = undefined
    if (this.stopped || this.pendingDecisions.size === 0) return
    const delay =
      delayMs ??
      (this.transport.socketConnected
        ? Math.min(WS_BACKSTOP_POLL_MS, Math.floor(this.config.idleTimeoutMs / 2))
        : this.config.pollMs)
    this.decisionPollTimer = setTimeout(() => {
      this.decisionPollTimer = undefined
      void this.pollPendingDecisions()
    }, delay)
  }

  private stopDecisionPollWhenIdle(): void {
    if (this.pendingDecisions.size > 0) return
    if (this.decisionPollTimer) clearTimeout(this.decisionPollTimer)
    this.decisionPollTimer = undefined
  }

  /** Missed-push backstop: read every pending decision and settle the ones that moved. */
  private async pollPendingDecisions(): Promise<void> {
    if (this.stopped) return
    this.keepTurnAliveForDecisions()
    for (const decisionId of [...this.pendingDecisions.keys()]) {
      try {
        const decision = await this.client.getDecision(decisionId)
        if (decision.status !== "open") await this.settleDecision(decision)
      } catch (error) {
        if (error instanceof ThreaApiError && error.status === 404) {
          this.failDecision(decisionId, error)
          continue
        }
        this.log(`decision ${decisionId} backstop poll failed: ${this.summarize(error)}`)
      }
    }
    this.scheduleDecisionPoll()
  }

  /** Reject the matching awaiters and withdraw their cards, so no answerable card outlives its asker. */
  private async abandonPendingDecisions(matches: (decision: DecisionRequest) => boolean = () => true): Promise<void> {
    const abandoned = [...this.pendingDecisions.values()].map((pending) => pending.decision).filter(matches)
    for (const decision of abandoned) this.failDecision(decision.id, new DecisionAbandonedError(decision.id))
    this.stopDecisionPollWhenIdle()
    await Promise.all(
      abandoned.map((decision) =>
        this.cancelDecision(decision.id).catch((error) =>
          this.log(`decision ${decision.id} withdraw failed: ${this.summarize(error)}`)
        )
      )
    )
  }

  /** Queue timeout closure behind posts so in-flight output cannot be overtaken. */
  private async onReplyTimeout(route: TurnRoute, generation: number): Promise<void> {
    if (!route.isCurrentDeadline(generation) || route.state !== "open") return
    await route.enqueue(() => this.runIdleTimeout(route, generation))
  }

  private async runIdleTimeout(route: TurnRoute, generation: number): Promise<void> {
    if (!route.isCurrentDeadline(generation) || route.state !== "open" || route.revoked) return
    const result = await this.closeUnanswered(route)
    if (!result.ok) this.log(`timeout close failed: ${result.message}`)
  }

  private clearInflight(invocationId: string): void {
    const entry = this.inflight.get(invocationId)
    if (!entry) return
    entry.revoke()
    this.inflight.delete(invocationId)
  }

  /** Acts only when both session and root match, so a stale event for a retired root cannot kill a re-registered runtime. */
  private async handleSessionArchived(payload: unknown): Promise<void> {
    const data = (payload ?? {}) as { runtimeSessionId?: unknown; rootStreamId?: unknown }
    if (typeof data.runtimeSessionId === "string" && data.runtimeSessionId !== this.config.runtimeSessionId) return
    const linked = this.link?.rootStreamId
    const rootStreamId = typeof data.rootStreamId === "string" ? data.rootStreamId : linked
    if (!rootStreamId || (linked && rootStreamId !== linked)) return
    await this.archive.archived(rootStreamId)
  }

  private async handleSessionRestored(payload: unknown): Promise<void> {
    const data = (payload ?? {}) as { runtimeSessionId?: unknown }
    if (typeof data.runtimeSessionId === "string" && data.runtimeSessionId !== this.config.runtimeSessionId) return
    await this.archive.restored()
  }

  /** `bot:session_archived` has no replay, so every poll tick and socket bootstrap re-derives archive state from the server. */
  private async probeArchiveBackstop(): Promise<void> {
    await this.archive.probe(this.link?.rootStreamId)
  }

  /** Fails in-flight turns, drops the link and goes offline; the worktree survives until the grace expires. */
  private async detachForArchive(rootStreamId: string): Promise<void> {
    const inflight = this.revokeAllRoutes()
    this.activeTurnStream = undefined
    this.link = undefined
    this.linkGeneration += 1
    this.resetReconnectHandoff()
    await this.reconnectFallbackTask
    this.reschedulePoll(this.archive.probeDelayMs)
    await this.waitForClaimDrain()
    const offline = this.enqueueOfflinePresence(
      () => !this.stopped && this.archive.pendingRootStreamId === rootStreamId
    )
    await this.failUnansweredRoutes(inflight)
    await offline
  }

  /** The grace expired with the scratchpad still archived: hand the connector its terminal wind-down. */
  private async windDownForArchive(rootStreamId: string): Promise<void> {
    await this.shutdown()
    await this.delegate.onArchived?.({ rootStreamId })
  }

  private startPoll(): void {
    this.reschedulePoll(this.config.pollMs)
  }

  private handleTransportDisconnected(): void {
    this.emptyNoSocketPolls = 0
    this.reschedulePoll(this.config.pollMs)
    if (this.pendingDecisions.size > 0) this.scheduleDecisionPoll(this.config.pollMs)
  }

  /** (Re)arm the poll timer. Replaces any pending tick so a state change can pull the next tick closer. */
  private reschedulePoll(delayMs: number): void {
    if (this.stopped) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => void this.pollTick(), delayMs)
  }

  private async pollTick(): Promise<void> {
    if (this.stopped) return
    await this.probeArchiveBackstop()
    if (!this.link) await this.ensureLink()
    if (!this.transport.socketConnected) await this.transport.connect()
    const claimed = await this.claimDrain()
    if (!this.stopped) this.reschedulePoll(this.nextPollDelay(claimed))
  }

  /**
   * Socket up: the slow backstop. Socket down: the configured fast cadence, doubling per
   * empty tick up to the cap so an idle session cannot burn the edge-request quota.
   * Claimed work resets the backoff.
   */
  private nextPollDelay(claimed: boolean): number {
    if (this.archive.detached) return this.archive.probeDelayMs
    if (this.transport.socketConnected) {
      this.emptyNoSocketPolls = 0
      return WS_BACKSTOP_POLL_MS
    }
    if (claimed) {
      this.emptyNoSocketPolls = 0
      return this.config.pollMs
    }
    const delay = Math.min(NO_SOCKET_POLL_CAP_MS, this.config.pollMs * 2 ** this.emptyNoSocketPolls)
    this.emptyNoSocketPolls = Math.min(this.emptyNoSocketPolls + 1, 30)
    return delay
  }

  private resetReconnectHandoff(): void {
    if (this.reconnectResetTimer) clearTimeout(this.reconnectResetTimer)
    this.reconnectResetTimer = undefined
    const wasHandoff = this.reconnectHandoff
    this.reconnectHandoff = false
    const onHandoffReset = this.onHandoffReset
    this.onHandoffReset = undefined
    if (!wasHandoff && !onHandoffReset) return
    let callbackTask: Promise<unknown> | undefined
    if (onHandoffReset) {
      try {
        callbackTask = Promise.resolve(onHandoffReset()).catch((error) =>
          this.log(`session-control handoff reset failed: ${this.summarize(error)}`)
        )
      } catch (error) {
        this.log(`session-control handoff reset failed: ${this.summarize(error)}`)
      }
    }
    if (this.stopped || !this.link || this.archive.detached) {
      if (callbackTask) this.reconnectFallbackTask = callbackTask
      return
    }
    let task: Promise<unknown>
    const restoreIntake = () => this.syncPresence().then(() => this.claimDrain())
    task = (callbackTask ? callbackTask.then(restoreIntake) : restoreIntake()).finally(() => {
      if (this.reconnectFallbackTask === task) this.reconnectFallbackTask = undefined
    })
    this.reconnectFallbackTask = task
  }

  /** Under the per-stream policy, mints each granted stream's key and advertises it so the owner can wrap to it; otherwise a no-op. */
  private async keyGrantedStreams(streamIds: string[]): Promise<void> {
    for (const streamId of streamIds) await this.bik.ensureForStream(streamId)
    await this.advertiseKeyring()
  }

  /** Drops a per-stream key the server's wrap deletion made useless, then re-advertises; the shared host key always stays. */
  private async keyRevokedStream(streamId: string): Promise<void> {
    await this.bik.dropStream(streamId)
    await this.advertiseKeyring()
  }

  /** Publishes a changed keyring and updates the hello body for reconnects. Must run before any wrap naming a new key. */
  private async advertiseKeyring(): Promise<void> {
    const advertised = this.bik.identities.map((identity) => identity.publicKeyId).join(",")
    if (advertised === this.advertisedKeyIds) return
    this.advertisedKeyIds = advertised
    Object.assign(this.hello, this.bik.presenceFields())
    await this.syncPresence()
  }

  private enqueuePresence(write: () => Promise<void>): Promise<void> {
    const queued = this.presenceTail.then(write)
    this.presenceTail = queued.catch(() => undefined)
    return this.presenceTail
  }

  /** Derive presence when this generation's queued write runs, not when queued. */
  private syncPresence(): Promise<void> {
    const lifecycle = this.lifecycle
    return this.enqueuePresence(async () => {
      if (lifecycle !== this.lifecycle || this.stopped || this.archive.detached) return
      const busy = this.reconnectHandoff || this.atCapacity
      await this.publishPresence(
        this.presenceBody(busy ? "busy" : "available", busy ? this.runtime.busyStatusText : undefined)
      )
    })
  }

  private enqueueOfflinePresence(isCurrent: () => boolean): Promise<void> {
    const lifecycle = this.lifecycle
    return this.enqueuePresence(async () => {
      if (lifecycle !== this.lifecycle || !isCurrent()) return
      await this.publishPresence(this.presenceBody("offline"))
    })
  }

  private async publishPresence(body: PresenceBody): Promise<void> {
    await this.transport.updatePresence(body)
    this.publishedCapabilities = JSON.stringify(body.capabilities)
    this.reportPresence(body)
  }

  /** Never a reason to fail a presence write: the report is bookkeeping for a supervisor. */
  private reportPresence(body: PresenceBody): void {
    if (!this.onPresence) return
    try {
      this.onPresence({
        runtimeKind: body.runtimeKind,
        instanceId: body.instanceId,
        runtimeSessionId: body.runtimeSessionId,
        displayName: body.displayName,
        status: body.status,
        capabilities: body.capabilities,
        manifest: body.manifest,
      })
    } catch (error) {
      this.log(`presence report failed: ${this.summarize(error)}`)
    }
  }

  private presenceBody(status: "available" | "busy" | "offline", statusText?: string) {
    return {
      runtimeKind: this.runtime.kind,
      instanceId: this.config.instanceId,
      runtimeSessionId: this.config.runtimeSessionId,
      displayName: this.config.displayName,
      status,
      acceptingInvocations: status === "available",
      capabilities: runtimeCapabilitiesFor(this.config.runtimeSessionId, this.delegate.sessionControl, {
        reactions: this.reactionsEnabled,
      }),
      manifest: effectiveRuntimeManifest(this.runtime.manifest, this.delegate.sessionControl),
      ...(statusText ? { statusText } : {}),
      ...this.bik.presenceFields(),
    }
  }

  private claimBody(mode: ClaimMode, excludeResponseStreamIds: string[] = []): Record<string, unknown> {
    return {
      runtimeKind: this.runtime.kind,
      instanceId: this.config.instanceId,
      runtimeSessionId: this.config.runtimeSessionId,
      supportedCapabilities: claimCapabilitiesFor(mode, {
        sessionControl: this.sessionControlEnabled,
        held: this.held,
        reactions: this.reactionsEnabled,
      }),
      claimTtlSeconds: CLAIM_TTL_SECONDS,
      ...(mode === "idle" && excludeResponseStreamIds.length > 0 ? { excludeResponseStreamIds } : {}),
    }
  }

  private replyDigest(text: string): string {
    return createHash("sha256").update(text).digest("hex")
  }

  private summarize(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 200)
  }
}
