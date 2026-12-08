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

/** Plain messages: what a running turn may take in, and the base of every idle claim. */
const MESSAGE_CAPABILITIES = ["active-scratchpad", "mentionable"] as const
const REACTION_CAPABILITY = "reaction"
const SEALED_HISTORY_ID_PREFIX = "sealed-"
export const QUEUED_MESSAGE_CAPABILITY = "queued-message"
export const SESSION_CONTROL_CAPABILITY = "session-control"
/** Advertised by every runtime with an actuator, because every one claims `queued-message` when idle. */
const ENQUEUE_COMMAND = "enqueue"
// Mirror Pi's STEER_DRAIN_LIMIT: how many queued messages one idle fold takes
// into a combined turn before stopping (a backstop, not an expected count).
const FOLD_LIMIT = 10

const CLAIM_TTL_SECONDS = 120
// With NO socket, the poll is the only delivery path, but a fast fixed cadence
// is how a single wedged session burned ~29k billed edge requests/day. Back off
// empty ticks exponentially from config.pollMs to this cap; a claimed turn or a
// socket reconnect resets to the fast cadence. Worst-case degraded latency for
// a socketless session is one cap interval.
const NO_SOCKET_POLL_CAP_MS = 2 * 60 * 1000
const CLAIM_RETRY_CAP_MS = 2 * 60 * 1000
// A runtime booting beside the connector usually answers within seconds; the
// cap keeps a long outage from logging a failed load every few seconds.
const CONTROL_OPTIONS_RETRY_BASE_MS = 2_000
const CONTROL_OPTIONS_RETRY_CAP_MS = 5 * 60 * 1000
const CONTROL_OPTIONS_REFRESH_MS = 2 * 60 * 1000
// Harness preflight can take 10s and replacement verification up to 15s.
export const RECONNECT_HANDOFF_FALLBACK_MS = 30_000
const MAX_CLAIMS_PER_DRAIN = 20
// Server-side cap on `excludeResponseStreamIds` (`claimInvocationSchema` in
// apps/backend/src/features/public-api/schemas.ts). A drain excludes every
// in-flight stream plus each stream it stopped, so the turn cap leaves room
// for a full drain of stops.
const MAX_EXCLUDED_RESPONSE_STREAMS = 32
const MAX_CONCURRENT_TURNS = MAX_EXCLUDED_RESPONSE_STREAMS - MAX_CLAIMS_PER_DRAIN
// Server-side cap on frames per bot:invocation:steps call (`stepsFrameSchema`
// in apps/backend/src/features/bot-runtimes/socket-handler.ts).
const MAX_STEP_FRAMES_PER_CALL = 50
const MAX_CONTEXT_MESSAGES = 12
const MAX_MESSAGE_CHARS = 2_000
// Recent messages to scan for inbound attachments. The trigger message is always
// the newest, so this comfortably covers it plus the history the agent is shown.
const ATTACHMENT_SCAN_LIMIT = 30
// Bounds retained stream keys and callback tokens while covering several hours of typical channel use.
export const COMPLETED_TURN_MEMORY = 64
// These 4xx responses can clear on retry; other 4xx responses permanently revoke the route.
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

/** A turn handed to the connector for execution by its runtime. */
export interface DeliveredTurn {
  invocationId: string
  streamId: string
  /** The stream tree the turn belongs to: the session's scratchpad, or a channel or DM root when the bot was mentioned there. */
  rootStreamId: string
  sourceMessageId: string
  content: string
  /** The source message's own text, without the id header, history or manifest `content` adds: for display, such as a thread title. */
  messageText: string
  /** The files `content`'s attachment manifest lists, for a runtime that takes some of them natively. */
  attachments: DownloadedAttachment[]
  /**
   * The turn arrived sealed (E2EE): everything the connector records for it is
   * ciphertext to the server, so a transcript tracer may run in full-detail
   * mode — the point of sealed steps is more for the owner, nothing for the server.
   */
  sealed: boolean
}

/**
 * How a connector drives its runtime for session control. `stop` is actuated by
 * the SDK itself (it manipulates SDK-owned turn state) using `interrupt()`;
 * every other advertised command is routed to `runCommand`, which returns the
 * user-facing ack markdown. `steer()` is how a plain message reaches a running turn.
 */
export interface SessionControlInvocationContext {
  rootStreamId: string
  /** The stream the command was typed in and is answered in: the root, or a thread under it. */
  streamId: string
  /** The message the user typed the command into — what a command anchors its thread on. */
  sourceMessageId: string
}

export interface SessionControlActuator {
  /** Command names to advertise (must be Threa catalog names, e.g. "model", "thinking", "compact", "run", "reload", "stop"). The SDK adds "enqueue" itself. */
  commands: readonly string[]
  /** Model options for the composer's arg picker. */
  modelSuggestions?: readonly ModelSuggestionInfo[]
  /** Levels for the canonical /thinking command's arg picker. */
  thinkingLevels?: readonly string[]
  /** Runtimes for the canonical /spawn command's arg picker. */
  spawnRuntimes?: readonly SpawnRuntimeInfo[]
  /** Which of them a `/spawn` naming no runtime lands on, so the picker offers its models first. */
  spawnDefaultRuntime?: string
  /**
   * Interrupt the runtime's current turn. False = control lost (e.g. pane gone).
   * The SDK always passes the stream the turn answers into; a serial runtime may
   * ignore it, but a runtime declaring `maxConcurrentTurns > 1` must interrupt
   * only that stream's turn.
   */
  interrupt(streamId?: string): boolean
  /**
   * Fold text into the RUNNING turn without interrupting it — the runtime's
   * native mid-turn steering (typing into Claude Code while it works). When
   * present, a plain message for a stream with a running turn is offered to
   * that turn at once. Return true only when the text joined the running turn:
   * the message then closes with it and the running invocation keeps its trace
   * and reply. False means the turn cannot take it now; the message waits for
   * the next turn in its stream. A throw fails the message. Absent, every
   * message waits for the next turn. A serial runtime may ignore `streamId`,
   * but a runtime declaring `maxConcurrentTurns > 1` must steer only that
   * stream's turn. `edit` is set when the text corrects a message the turn
   * already took (an edited source message), so a runtime can tell a correction
   * from a new message. `answer` is the message's own text, without the id
   * header or attachment manifest `text` may carry, for a runtime that takes a
   * steered message as the answer to a question it has open.
   */
  steer?(
    text: string,
    streamId: string,
    attachments: DownloadedAttachment[],
    options?: { edit?: boolean; answer?: string }
  ): Promise<boolean> | boolean
  /**
   * A provider quota hold is on and the turn in flight will resume by itself.
   * While true, nothing is steered into a running turn and no `/enqueue`d
   * message is claimed. Plain messages wait for the resumed or next turn;
   * `/enqueue`d ones wait until the hold ends and no turn is in flight for
   * their stream.
   */
  isHeld?(): boolean
  /**
   * Load the arg pickers' options from the runtime; reject when they could not
   * be loaded. `start()` calls it without waiting for it, and a rejection is
   * logged and retried with capped backoff. After a success it is called again
   * every few minutes, and presence is republished whenever what it advertises
   * changed, so a model the runtime gains reaches the pickers without a restart.
   * A failed refresh must keep the options it last loaded.
   */
  loadOptions?(): Promise<void>
  runCommand(
    name: string,
    args: string,
    context: SessionControlInvocationContext
  ): Promise<{
    /** False rejects the command: it closes as failed with `message` as the reason and nothing is posted. */
    ok: boolean
    /** What the command did ("Set the model to opus"). It lands on the command's own entry, not in the stream. */
    summary?: string
    /** Reply markdown, for a command whose result is content the user asked for (`/status`'s report) rather than an account of it. */
    message?: string
    afterAck?: () => unknown | Promise<unknown>
    /**
     * Hand the still-open command to another process, which drives its steps
     * and closes it with this claim. Nothing is posted and the SDK stops
     * observing the command once the handoff returns; a throw fails it here.
     */
    handoff?: (claim: HandedOffCommandClaim) => unknown | Promise<unknown>
    /**
     * Set by a handoff this session outlives (`/spawn` launches a second agent).
     * The default assumes the handoff is winding this session down, so presence
     * parks busy and claiming pauses until the process is gone; a session that
     * keeps running must answer the next message instead of sitting out the
     * fallback window. `onHandoffReset` belongs to the parked path only.
     */
    handoffKeepsSessionRunning?: boolean
    onHandoffReset?: () => unknown | Promise<unknown>
  }>
}

/** What another process needs to report on, renew and close a claimed command. */
export interface HandedOffCommandClaim {
  workspaceId: string
  invocationId: string
  instanceId: string
  claimToken: string
}

/**
 * What a connector implements. The SDK owns the whole session lifecycle —
 * linking, claiming, steer/stop semantics, presence, idle timeouts, claim
 * renewal, attachments — and calls the delegate at the two points a runtime
 * differs: delivering a turn into it, and (optionally) driving it.
 */
export interface RemoteSessionDelegate {
  /** Push a turn into the runtime. Resolve when handed off (not when answered). */
  deliverTurn(turn: DeliveredTurn): Promise<void>
  /**
   * The scratchpad link was created or resumed (also after an unarchive
   * reattach). Runs before the link is committed locally and before presence
   * is synced, so a connector can record what this process now owns. A throw
   * leaves the session unlinked for this tick (the next poll links again); it
   * does not stop the session from connecting or claiming meanwhile.
   */
  onLinked?(link: RuntimeSessionLink): Promise<void> | void
  /**
   * Opt in to reaction invocations: claims ask for `reaction` and presence
   * advertises `supportsReactions`. Off by default so a connector that runs a
   * fixed command per turn is never re-run by an emoji.
   */
  reactions?: boolean
  /** Present iff the connector can drive the runtime. Gates advertising session control (fail-safe). */
  sessionControl?: SessionControlActuator
  /**
   * The linked scratchpad was archived (the server already ended the session
   * link) and stayed archived through the restore grace window. Called after
   * the SDK has gone offline and failed its in-flight turns; the connector
   * finishes the wind-down — the Claude channel pushes its branch and kills
   * its own tmux window, so this hook may never return. An unarchive within
   * the grace window reattaches the session instead and this never fires.
   */
  onArchived?: (payload: { rootStreamId: string }) => Promise<void> | void
  /**
   * A session create was refused because this identity's scratchpad is
   * archived. `rootStreamId` is the root the link was pinned to
   * (`expectedRootStreamId`), when it was. Nothing is linked; the SDK retries
   * on every poll tick until the connector stops it.
   */
  onLinkRefusedArchived?: (payload: { rootStreamId?: string }) => Promise<void> | void
}

export interface ShutdownOptions {
  /**
   * The host runtime died under us — stdin closed and the parent process is
   * gone: an OOM kill, a crash, a supervisor that took the pane down. A host
   * that quit and closed us on the way out does not set this.
   */
  hostGone?: boolean
}

/** The connector's runtime identity and user-facing wording. */
export interface RuntimeDescriptor {
  /** Threa runtime kind, e.g. "claude-code-channel". */
  kind: string
  /** `bot:hello` output manifest. */
  manifest?: BotRuntimeHello["manifest"]
  /** Presence status text while a turn is executing, e.g. "Working in Claude Code…". */
  busyStatusText: string
  /** Trace note recorded when a turn is handed to the runtime. */
  forwardedNote?: string
  /** Error recorded on in-flight turns when the session shuts down. */
  shutdownErrorMessage: string
  /**
   * Streams that may run a turn at the same time. Absent = 1 = serial: one turn
   * at a time across the whole session. Above 1, at most one turn per response
   * stream runs, and the actuator must honour the `streamId` passed to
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

/**
 * Extract the session-control command (name + args) from a claimed invocation.
 * Prefers the structured `metadata.command` the dispatch endpoint stamps; falls
 * back to parsing the `/name args` prompt for a session-control invocation.
 */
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

/**
 * Turn a claimed invocation into the body the runtime reads. The source message
 * is the request; any hydrated history follows as compact context.
 */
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
      // A sealed history message carries no id on the wire, only its sequence.
      const id = !messageIds || message.messageId.startsWith(SEALED_HISTORY_ID_PREFIX) ? "" : ` (${message.messageId})`
      return `- ${author}${id}: ${content}`
    })

  if (history.length === 0) return prompt
  return [prompt, "", "Earlier in this scratchpad (oldest first, for context):", ...history].join("\n")
}

/**
 * The source message's text, headed by its id when the runtime reacts (a reaction
 * names its message). A reaction claim's prompt names the reacted message itself.
 */
function formatSourcePrompt(invocation: ClaimedInvocation, messageIds: boolean): string {
  const prompt = invocation.promptMarkdown.trim() || "(empty message)"
  if (!messageIds || invocation.trigger === REACTION_CAPABILITY || !invocation.sourceMessageId) return prompt
  return `Message ${invocation.sourceMessageId}:\n${prompt}`
}

/** What one or more messages hand the runtime: text with the attachment manifest appended, and the files it lists. */
interface TurnInput {
  content: string
  attachments: DownloadedAttachment[]
}

function turnInput(content: string, { downloaded, oversized }: InboundAttachments): TurnInput {
  const manifest = formatInboundAttachmentManifest(downloaded, oversized)
  return { content: manifest ? `${content}\n\n${manifest}` : content, attachments: downloaded }
}

/** One prompt for several messages answered by one turn (most recent last). */
export function buildSteerContent(parts: string[]): string {
  if (parts.length === 1) return parts[0]!
  return ["Handle all of the following together (most recent last):", "", parts.join("\n\n---\n\n")].join("\n")
}

/** Capabilities advertised in hello + presence. Session control only when the connector can drive the runtime. */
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

/** Which capabilities a claim asks for: everything (idle), session control (busy), or plain messages for a running turn. */
export type ClaimMode = "idle" | "busy" | "running-turn"

/**
 * Capabilities to claim with. Idle: everything we support, minus `/enqueue`d
 * messages while a quota hold is on. Busy (a turn in flight): session-control
 * ONLY, so /stop jumps the queue while a normal follow-up waits (or is steered
 * in through its own scoped claim). Empty when busy without runtime control
 * (callers must not claim in that state). Running-turn: plain messages only,
 * never `/enqueue`d ones, which wait for idle.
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
  /** Running turn whose input incorporated this folded/swept claim. */
  runningOwnerInvocationId?: string
  /**
   * Joined its owner mid-turn rather than being folded in at its start: an edit
   * steers the correction into the owner, a cancel unbinds only this claim.
   */
  steered?: true
}

/** The turn's source moved on between preparing a post and putting it on the wire. */
class StaleInputError extends Error {}

/**
 * The descriptive half of a presence body, handed to {@link RemoteSessionOptions.onPresence}
 * after it has been published. Status is included so a supervisor can tell a
 * session that is running from one that shut down; the BIK is not, because it
 * belongs to the running process alone.
 */
export interface RuntimePresenceReport {
  runtimeKind: string
  instanceId: string
  runtimeSessionId: string
  displayName: string
  status: "available" | "busy" | "offline"
  capabilities: Record<string, unknown>
  manifest: Record<string, unknown>
}

/** A presence body on the wire: the report's fields plus the status text and BIK the server needs. */
type PresenceBody = RuntimePresenceReport & Record<string, unknown>

export interface RemoteSessionOptions {
  config: RemoteSessionConfig
  client: ThreaClient
  delegate: RemoteSessionDelegate
  runtime: RuntimeDescriptor
  /** Injectable for tests. */
  transport?: BotRuntimeTransport
  /**
   * Tap for the workspace-wide `delegation:available` socket nudge (roadmap
   * 5.4) — wire it to a `DelegationRunner.notifyAvailable()`. The nudge payload
   * carries the delegation id so a runner lacking the stream grant can claim it
   * by id (and, on 404, request access, F3). Only fires on the SDK-constructed
   * transport; an injected transport owns its callbacks.
   */
  onDelegationAvailable?: (payload?: DelegationAvailableNudge) => void
  /**
   * Called with every presence this session publishes, hello included, once the
   * write has gone through. A supervising connector records it so presence can
   * be held while the session's process is not running; a public connector has
   * no use for it and leaves it unset.
   */
  onPresence?: (presence: RuntimePresenceReport) => void
  log?: (message: string) => void
  /** Override the archive→restore grace window (tests). */
  archiveGraceMs?: number
}

/**
 * A linked Threa scratchpad session for one runtime instance. Owns the whole
 * loop: link creation, claim drain + busy semantics, steer/stop, presence,
 * idle timeouts, claim renewal, and attachment plumbing. Connectors implement
 * `RemoteSessionDelegate` and call `sendInterim`/`reply` from their runtime.
 */
/** What a connector asks its human when it cannot make the call itself. */
export interface DecisionRequestInput {
  title: string
  /** Markdown body shown under the title on the card. */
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
  /** The turn's sealing state, kept so the answer's sealed note can be opened. */
  sealing?: SealingState
  resolve: (outcome: DecisionOutcome) => void
  reject: (error: Error) => void
}

function decisionAbortError(decisionId: string): Error {
  const error = new Error(`Decision ${decisionId} was aborted by its caller.`)
  error.name = "AbortError"
  return error
}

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
   * The plain message a running turn could not take, per stream. Still claimed
   * and observed; the drain starts the stream's next turn with it once no route
   * (open or closing) remains for it. One per stream: `claimForRunningTurn`
   * skips a stream that already has one.
   */
  private readonly nextTurnBacklog = new Map<string, ClaimedInvocation>()
  // Weak ownership avoids retaining every unique cancelled invocation id for
  // the lifetime of a long-running connector while still fencing references
  // held by an interceptor/fold/command that outlive map removal.
  private readonly cancelledInvocations = new WeakSet<RoutedInvocation>()
  private claimDrainRequested = false
  private claimDrainScheduled = false
  // The invocation whose turn is executing — the stream a relayed permission
  // prompt belongs in. Set when a non-intercepted invocation is pushed to the
  // runtime. Tracking it beats guessing from the in-flight map, where a
  // follow-up claimed during an open-permission window would otherwise be
  // picked as the (wrong) target.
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
    // The transport re-sends this exact object on every reconnect hello, so the
    // key fields assigned into it at start() (after ensure()) ride every one.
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
            // A reconnect is exactly when an archive push went missing, so
            // re-derive before trusting the link the bootstrap arrived on.
            void this.probeArchiveBackstop()
            // Catch-up for the grants that landed while this instance was down.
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

  /**
   * Where this install's E2E keys live and which one it holds. Built lazily so
   * an operator who never enables encryption is not asked to pick a key store.
   */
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

  // --- Lifecycle ------------------------------------------------------------

  async start(): Promise<void> {
    // Keys before the first hello/presence write: the server reads an
    // advertised keyring as the instance's complete set, so a write without
    // these fields unregisters every key and breaks sealed-claim wrap coverage.
    await this.bik.ensure()
    this.advertisedKeyIds = this.bik.identities.map((identity) => identity.publicKeyId).join(",")
    Object.assign(this.hello, this.bik.presenceFields())
    await this.verifyPrincipal()
    void this.loadSessionControlOptions()
    await this.ensureLink()
    // A shutdown during the awaits above must not reopen the socket.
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
    // Unlinked, the link's presence write and the first hello carry the options.
    const advertised = JSON.stringify(
      runtimeCapabilitiesFor(this.config.runtimeSessionId, control, { reactions: this.reactionsEnabled })
    )
    if (this.link && advertised !== this.publishedCapabilities) await this.syncPresence()
  }

  /** Create (or recover) the scratchpad link. Best-effort so a transient Threa outage self-heals on the next poll tick. */
  private async ensureLink(): Promise<void> {
    // While detached the controller's reattach is the ONLY path allowed to
    // relink: a link created here would cancel a wind-down against a
    // scratchpad that is still archived server-side.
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
    // A pre-archive session-create can resolve AFTER the archive lands;
    // committing it would resurrect a link to a scratchpad that is archived
    // server-side and hide the detach from the next probe.
    if (this.stopped) return false
    if (this.archive.generation !== generation) {
      this.log("link response raced an archive state change — dropped; the next probe decides")
      return false
    }
    await this.delegate.onLinked?.(link)
    // The callback can take real time (it may write files); a shutdown or
    // archive that landed meanwhile must win, same as above.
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
    // Fast, idempotent teardown first so SIGTERM cleanup isn't held hostage by
    // slow writes when Threa is the thing that's unreachable. Dropping the socket
    // before the offline push means updatePresence falls straight to HTTP rather
    // than waiting on an ack from a connection that's already going away.
    this.transport.disconnect()
    // Fence before awaits so an in-flight completion cannot resurrect the route or presence.
    const routes = this.revokeAllRoutes()
    await this.waitForClaimDrain()
    await Promise.all([this.enqueueOfflinePresence(() => this.stopped), withdrawals])
    if (options.hostGone && routes.length > 0) {
      // Renewal stopped above, so the claims expire on the server and the
      // next runtime on this scratchpad — the revival — claims the same
      // messages again and answers them as its own turns. Failing them here
      // would close those turns for good with nobody left to read the error.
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
        // Let /complete settle before /fail so an acknowledged answer cannot be overwritten.
        Promise.resolve(route.closing)
          .catch(() => undefined)
          .then(() => {
            if (route.state === "closed") return undefined
            return Promise.allSettled(
              [route.invocation, ...route.contributors].map((invocation) =>
                this.client.fail(invocation.id, {
                  instanceId: this.config.instanceId,
                  claimToken: invocation.claimToken,
                  // The shutdown message is a fixed string (never turn content), so it
                  // is safe on sealed turns too.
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
      // Detached-pending-restore probes always wait. Cold starts replace by
      // default, but supervisors reviving a known stream can force wait so an
      // archive between their preflight and process launch cannot mint another
      // scratchpad.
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
      // A resume of a pre-existing PLAINTEXT scratchpad — nothing to provision,
      // but the user asked for encryption, so say why they aren't getting it.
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
   * Resolve the owner-key half of an E2E create. Throws with an actionable
   * message when the owner has no encryption key — ensureLink logs it and
   * retries each poll tick, so the session self-heals the moment the owner
   * sets up encryption. This install's own key is phase two's to mint: under
   * the per-stream policy it is keyed to a scratchpad that does not exist yet.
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
   * Phase two of the encrypted create: mint the generation-0 stream key, wrap
   * it to the owner's UIK + this install's BIK, and store the wraps. Until this
   * lands nobody can seal into the scratchpad (INV-E1 keeps plaintext out), so
   * a failure retries in place; a 409 means an earlier attempt landed.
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
        // 409: a previous attempt (this process or a crashed predecessor) landed.
        if (error instanceof ThreaApiError && error.status === 409) return
        if (attempt >= 3) throw error
        await new Promise((resolve) => setTimeout(resolve, attempt * 1_000))
      }
    }
  }

  // --- Claiming -------------------------------------------------------------

  /** Returns whether at least one invocation was claimed (feeds the poll backoff reset). */
  private claimDrain(): Promise<boolean> {
    // No claims while detached-pending-restore: the scratchpad is archived, so
    // any claimable work predates the archive and would reply into a closed
    // stream. Restore re-runs the drain.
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
    // Parallel mode only: streams a /stop in this drain asked to keep quiet.
    const stoppedStreams = new Set<string>()
    try {
      for (let i = 0; i < MAX_CLAIMS_PER_DRAIN; i++) {
        // One normal turn at a time: once a turn is in flight we claim with
        // session-control caps ONLY, so /stop still reaches us mid-turn. Without
        // runtime control there's nothing to claim while busy: strict
        // one-at-a-time. With `maxConcurrentTurns > 1` "busy" means at capacity;
        // under it we claim everything except streams already running. A
        // steer-capable runtime then takes plain messages for the streams that
        // are running (`claimForRunningTurn`) and injects them into those turns.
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
          // After a stop, don't immediately pull the next queued turn — the user
          // asked for quiet (mirrors Pi's runStopCommand). In parallel mode the
          // quiet is that stream's only; other streams keep draining.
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
          // Adoption can occupy the stream while an idle claim is on the wire.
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
        // Session control queued behind the folded messages still runs, and
        // still runs against the turn the fold just started — a queued /stop
        // must stop it, not the turn after it.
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
   * Claim one invocation and, when it arrives sealed, hydrate it in place: open
   * the SSK wraps with this install's BIK, decrypt the trigger + history, and
   * stash the {@link SealingState} every reply/step seals with. From here on the
   * invocation looks like a plaintext one to the rest of the loop — only the
   * write paths branch on `sealing`. A hydration failure fails the invocation
   * loudly (scrubbed reason) and reports "nothing claimed" rather than throwing
   * the drain into a TTL-recycle loop.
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
      // Wraps and the message AAD bind to the ROOT stream that owns the E2E key.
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
    // A connected socket's next poll can be 15 minutes away. Retry the failed
    // claim independently, and don't let new pushes bypass the cooldown.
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
    // Never reuse output prepared under the previous source revision/key.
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
    } catch {
      // Backend authority still fences output when native control is gone.
    }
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
    // reply() removes the entry before its first await. If renewal wins during
    // reply preparation, do not steer a turn that is already closing; fence its
    // pending output and let the backend perform the restart instead.
    const ownerId = context.steered ? context.runningOwnerInvocationId : invocationId
    const route = ownerId ? this.inflight.get(ownerId) : undefined
    if (!steer || !route || !this.isOpen(route)) {
      this.abortForInputRestart(context)
      return "restart-required"
    }

    // Renewal has already rotated the backend's accepted reply generation.
    // Install the matching revision/sealing state before any awaited attachment
    // rebuild or steering so concurrent trace/reply code can never use the old
    // cryptographic fence. Output methods pause while updateInProgress is true.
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
    // A task (not an awaited/microtask re-entry) lets the currently executing
    // cancellation callback leave its global adapter queue before a replacement
    // observation calls handle.sync().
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
    // A sealed turn's error text could echo decrypted content — scrub to a
    // generic reason (the /fail wire itself is shared, model A).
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
   * Start one turn that answers this message together with every ordinary
   * message still queued behind it, so one reply answers them all rather than
   * one turn per message. Return any session-control commands the sweep pulled
   * up with them.
   *
   * The primary invocation keeps the reply; the folded ones close without a
   * response of their own. Session control is never folded as text — a queued
   * `/stop` has to stop the turn, not become a line in its prompt — so it is
   * handed back to the caller.
   */
  private async startFoldedTurn(invocation: ClaimedInvocation): Promise<ClaimedInvocation[]> {
    const primary = await this.buildTurnContent(invocation)
    if (this.isClaimCancelled(invocation)) return []
    const folded: ClaimedInvocation[] = []
    const control: ClaimedInvocation[] = []
    try {
      for (let i = 1; i < FOLD_LIMIT; i++) {
        // Scoped to the primary's response stream, server-side. Folding across
        // streams would answer one stream's question in another and close the
        // rest unanswered, and a claim taken by mistake cannot be released —
        // so the filter has to keep it from being claimed at all. Sealing rides
        // along: a stream is uniformly sealed or uniformly plaintext.
        const extra = await this.claimNext("idle", invocation.responseStreamId).catch(() => null)
        if (!extra) break
        this.markClaimProcessing(extra)
        if (this.isClaimCancelled(extra)) continue
        if (isSessionControlInvocation(extra)) {
          control.push(extra)
          // Stop folding at a control command: everything after it belongs to
          // whatever that command decides.
          break
        }
        folded.push(extra)
      }
      // A folded source can change while a later scoped claim or download is
      // awaited. Its callback requests a restart for that claim; omit its stale
      // snapshot from this turn and leave it for backend replacement rather
      // than executing content that is no longer canonical.
      const foldedParts = await this.foldedTurnParts(folded)
      // An archive can land while the sweep awaits; delivering into a detached
      // link publishes busy for a turn whose reply cannot arrive.
      if (this.stopped || this.archive.detached) {
        // Leave the folded messages claimed, exactly as the primary is left:
        // closing them here would discard their content for good, while the
        // primary comes back on the next drain. The drain's own guard says the
        // restore re-runs the pass — that has to mean all of it.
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
      // Never throw past here. Control claimed by the sweep has to run even when
      // delivery failed — otherwise a swept /stop is claimed, never handled, and
      // interrupts an unrelated turn once its claim expires. The messages fail
      // loudly instead of vanishing into a silent close.
      const reason = `Could not start the turn: ${this.summarize(error)}`
      // The primary was registered in `inflight` before the delegate ran, so a
      // throw would otherwise leave the session reporting busy — claiming
      // session-control only — until the idle timeout fired on an invocation
      // that is already terminal.
      this.clearInflight(invocation.id)
      await this.failInvocation(invocation, reason).catch(() => undefined)
      await Promise.all(folded.map((item) => this.failInvocation(item, reason).catch(() => undefined)))
    }
    return control
  }

  /**
   * The content each folded message contributes, attachments included, for the
   * ones still live once every download has landed. Every claim here is under
   * `observeClaim`, which renews it on its own timer, so a slow download cannot
   * expire the claims the sweep is holding.
   */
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
    // This is the turn the runtime is now executing; a permission prompt it
    // triggers belongs in this invocation's stream.
    this.activeTurnStream = invocation.responseStreamId
    await this.syncPresence()
    await this.recordForwardedStep(invocation).catch(() => undefined)
    // `syncPresence` yields, and an archive landing in that window fails this
    // invocation and clears it from `inflight`. Handing it to the runtime
    // anyway would execute a turn whose reply the server has already closed.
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

  /**
   * Close a control invocation with session-authored text or no response. Final
   * replies and idle timeouts use the prepared-close path so ambiguous retries
   * retain their exact wire body.
   */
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
            // A command can change what presence advertises, like the /thinking levels a new model offers.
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
    // If the interrupt can't be sent (runtime control lost), the runtime is
    // still running — don't close its in-flight turns as if we stopped them.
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

  // Commands can't be typed in a channel or DM, so a turn a mention started
  // there is stopped from the scratchpad root.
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
   * Claim one plain message for a stream whose turn is running, so a
   * steer-capable runtime takes it into that turn at once. Scoped by response
   * stream, server-side, to the running ones only: an unscoped plain claim
   * while busy would start a second turn. Nothing while a quota hold is on,
   * never `/enqueue`d messages, and nothing for a stream whose earlier messages
   * already wait for its next turn, so none overtakes them.
   */
  private async claimForRunningTurn(): Promise<ClaimedInvocation | null> {
    if (!this.delegate.sessionControl?.steer || this.held) return null
    for (const streamId of this.inflightStreams()) {
      const waiting = this.nextTurnBacklog.get(streamId)
      // A cancelled claim was fenced when it was cancelled; it holds no place in line.
      if ((waiting && !this.isClaimCancelled(waiting)) || !this.openRouteForStream(streamId)) continue
      const invocation = await this.claimNext("running-turn", streamId).catch(() => null)
      if (invocation) return invocation
    }
    return null
  }

  /**
   * Inject a claimed plain message into the turn running in its stream. Only a
   * confirmed injection binds it to that turn (it then closes with it) and puts
   * a `steer` step on the turn's trace. A runtime that cannot take it now leaves
   * it for the stream's next turn; a thrown steer fails it. An injection the
   * runtime took after the turn closed is the runtime's to run: delivering it
   * again would run it twice, so it closes like the turn it joined.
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
    // A route still in flight requests the drain when it closes.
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

  /**
   * Seal a session-control command ack under the stream key, when the claim
   * carried the SSK wraps (an E2E scratchpad). Returns undefined on a plaintext
   * claim or a key race — the caller then takes the plaintext path, which
   * closes silently on E2E rather than showing the command as failed.
   */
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

  /**
   * Close a session-control command with an account of what it did. The summary
   * lands on the command's own entry, so nothing is posted in the stream and
   * there is nothing to seal — it states what happened and never quotes stream
   * content, the same way the dispatched entry already carries the command args.
   */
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
    // Sealed session-control reply on E2E: seal it under the stream key and post
    // it as `sealedReply`. Falls through to the plaintext path when the bot can't
    // seal (no wrap / key race), which silently closes on E2E.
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
      // Reached only when the reply couldn't be sealed (no BIK / wrap race, so
      // `sealSessionControlAck` returned undefined). On an E2E scratchpad the
      // plaintext reply is rejected with E2E_STREAM_PLAINTEXT_UNSUPPORTED; close
      // silently — the command still ran and command:completed carries the
      // feedback. Narrow to that exact code so a capability/validation 400 isn't
      // masked as a successful close (INV-11, fail loud).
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

  /**
   * Close every in-flight turn that an interrupt just aborted, so none
   * idle-hangs for an hour. Nothing is posted: the /stop that caused
   * the interrupt closes with its own account of it, on its own entry.
   */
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

  /**
   * The text a message steered into a running turn contributes: its prompt and
   * the manifest of its own attachments — no history and no history
   * attachments, the running turn already has them.
   */
  private async steerContent(
    invocation: ClaimedInvocation,
    options: { strictAttachments?: boolean; signal?: AbortSignal } = {}
  ): Promise<TurnInput> {
    return turnInput(
      formatSourcePrompt(invocation, this.reactionsEnabled),
      await this.inboundAttachments(invocation, { ...options, sourceOnly: true })
    )
  }

  /**
   * Download the turn's inbound attachments. `sourceOnly` skips the history
   * messages' attachments and takes the source message's alone.
   */
  private async inboundAttachments(
    invocation: ClaimedInvocation,
    options: { strictAttachments?: boolean; signal?: AbortSignal; sourceOnly?: boolean } = {}
  ): Promise<InboundAttachments> {
    const none: InboundAttachments = { downloaded: [], oversized: [] }
    if (options.signal?.aborted) throw options.signal.reason
    // The reacted message is the bot's own: its attachments are not something the user just sent.
    if (invocation.trigger === "reaction") return none
    // A sealed turn's attachments come from the refs hydration opened out of the
    // sealed payloads — the plaintext message list only holds ciphertext
    // placeholders, so there is nothing to scan there. The S3 object is opaque
    // ciphertext; the ref's key decrypts it locally.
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
    // Best-effort: a discovery/download failure (e.g. a key without
    // attachments:read) must never block the prompt from reaching the runtime.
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

  // --- Interim + final output ------------------------------------------------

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

  /**
   * A reply that carries no words and no attachments, or only the
   * no-response sentinel, closes as `noResponse`; a sentinel trailing real
   * content is dropped and the content posts — the wire's own word for a
   * turn that said nothing — instead of standing in a message the session never
   * wrote.
   */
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
    // Teardown owns reinsertion and presence if it advanced the route generation.
    if (route.isFenced(this.lifecycle)) return
    // Keep the same object so ids reserved by posts queued behind this close remain visible.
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
    // A send is a sign of life: push the idle timeout out so a turn that keeps
    // posting progress is never force-closed.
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
    // Resolve an ambiguous earlier close before posting changed text under a new id.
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
   * Close an in-flight turn because the runtime finished it, without the agent
   * calling `reply`. The caller passes `finalText` only when no post already
   * carries it:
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
   * Close an in-flight turn as failed: the runtime reported the work itself
   * failed, so nothing is posted and the invocation carries the reason. Mirrors
   * what the delivery catch path does after `registerTurn` — the route dies,
   * presence frees up, and the next claim drain runs. Tracked as the route's
   * closing task so a shutdown mid-fail awaits it instead of failing the turn
   * a second time. Returns false when this session holds no route for the id or
   * the turn already closed, so nothing was failed.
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
   * Record trace steps against an in-flight turn. Fire-and-forget: a failed
   * frame is logged and dropped, not retried — steps are ephemeral progress,
   * not state. Returns false when the invocation is no longer taking work
   * (answered, expired, superseded, or its completion is already on the wire),
   * which a transcript tailer uses as its stop signal. Frames must arrive
   * already redacted (or full, on a sealed turn — the tailer decides); this
   * method ships them verbatim, sealing each one under the stream key when the
   * turn is sealed so plaintext step content never leaves the machine on an E2E
   * scratchpad.
   */
  async recordSteps(invocationId: string, frames: StepFrame[], statusText?: string): Promise<boolean> {
    const entry = this.openRoute(invocationId)
    if (!entry) return false
    // Keep the tracer alive but do not emit old-turn frames while the runtime is
    // being steered onto a newer authoritative input.
    if (this.observedClaims.get(invocationId)?.updateInProgress) return true
    // The server rejects >50 frames per steps call (plaintext and sealed alike),
    // so a large batch (e.g. a transcript replay after late binding) ships in chunks.
    for (let start = 0; start < frames.length; start += MAX_STEP_FRAMES_PER_CALL) {
      const chunk = frames.slice(start, start + MAX_STEP_FRAMES_PER_CALL)
      const sourceRevision = entry.invocation.sourceRevision
      let accepted = false
      if (entry.invocation.sealing) {
        // Sealed turn: seal each frame under the stream key and ship on the
        // sealed wire. No statusText — the sealed wire deliberately carries
        // none (a plaintext status derived from sealed content would leak).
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
      // The turn can close during an awaited send (reply, /stop, idle timeout)
      // — exactly the long multi-chunk replays this loop exists for. Recheck so
      // the returned boolean stays an honest stop signal for the tailer.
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
    // The server refuses a plaintext body on an encrypted stream, but only after the files went up unsealed.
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

  /**
   * The stream a control command acts on: its own in parallel mode, every stream
   * (undefined) in serial mode, where one turn runs whichever stream it answers.
   */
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

  /** React to a message as the bot, or remove the reaction. */
  async react(input: { emoji: string; messageId: string; remove?: boolean }): Promise<void> {
    await this.client.setReaction(input.messageId, input.emoji, !input.remove)
  }

  /** The stream a call acts on: the named one, else the only in-flight turn's, else the active turn's. Throws `ambiguous` when several run. */
  private actingStream(streamId: string | undefined, ambiguous: string): string | undefined {
    if (streamId) return streamId
    if (this.parallel && this.inflightStreams().size > 1) throw new Error(ambiguous)
    return (this.parallel ? [...this.inflightStreams()][0] : undefined) ?? this.activeTurnStream
  }

  // --- Decisions ------------------------------------------------------------

  /**
   * Put a call the runtime cannot make to the human on the stream and block on
   * the answer. The card is opened over HTTP; the answer arrives on the bot
   * plane (`decision:resolved`/`decision:cancelled`) with a `getDecision` poll
   * on the socket backstop cadence as the missed-push insurance.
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
    // A decision that landed non-open already (an instant resolve, an expiry
    // race) never gets a push — settle from what the POST returned.
    if (decision.status !== "open") {
      return this.outcomeFor(decision, await this.decisionNote(decision, sealing))
    }
    // shutdown() during the POST already ran abandonPendingDecisions over an
    // empty map, so registering now would strand this caller forever.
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
   * The question half of a sealed create body: the title, body and option
   * labels travel inside the ciphertext, leaving only ids and tones for the
   * server to validate an answer against. The AAD binds the seal to the stream
   * the card is posted to, which on a thread is not the root the key hangs off,
   * and to an id minted here because the seal needs it before the row exists.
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

  /**
   * The note the human attached, opened when it is sealed. A note that will not
   * open settles the decision without one: the answer itself is readable either
   * way, and losing the note beats stranding the turn on it.
   */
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

  /**
   * (Re)arm the decision backstop, replacing any pending tick. The socket-up
   * cadence is bounded by half the turn's idle timeout because this poll is
   * also what keeps a turn blocked on an open card alive.
   */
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
        // A decision the requester can no longer read is never coming back;
        // everything else is transient and retried on the next tick.
        if (error instanceof ThreaApiError && error.status === 404) {
          this.failDecision(decisionId, error)
          continue
        }
        this.log(`decision ${decisionId} backstop poll failed: ${this.summarize(error)}`)
      }
    }
    this.scheduleDecisionPoll()
  }

  /** Teardown: nobody is left to answer, so no connector may keep awaiting one. */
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

  /**
   * A `bot:session_archived` push. Scoped to this session AND this root: a
   * runtime that re-registered under a new session id, or a cold start that
   * replaced an archived scratchpad with a fresh one, must not die to a stale
   * event for the retired root.
   */
  private async handleSessionArchived(payload: unknown): Promise<void> {
    const data = (payload ?? {}) as { runtimeSessionId?: unknown; rootStreamId?: unknown }
    if (typeof data.runtimeSessionId === "string" && data.runtimeSessionId !== this.config.runtimeSessionId) return
    const linked = this.link?.rootStreamId
    const rootStreamId = typeof data.rootStreamId === "string" ? data.rootStreamId : linked
    if (!rootStreamId || (linked && rootStreamId !== linked)) return
    await this.archive.archived(rootStreamId)
  }

  /** A `bot:session_restored` push: the server revived this session's link. */
  private async handleSessionRestored(payload: unknown): Promise<void> {
    const data = (payload ?? {}) as { runtimeSessionId?: unknown }
    if (typeof data.runtimeSessionId === "string" && data.runtimeSessionId !== this.config.runtimeSessionId) return
    await this.archive.restored()
  }

  /**
   * `bot:session_archived` is a one-shot push with no replay: a socket that was
   * down when the archive landed never learns of it, and the runtime then holds
   * a link to a dead scratchpad forever — taking its tmux window and worktree
   * with it. Re-derive from the server on every poll tick and socket bootstrap.
   */
  private async probeArchiveBackstop(): Promise<void> {
    await this.archive.probe(this.link?.rootStreamId)
  }

  /**
   * Detach effects. No more work can arrive, so fail any in-flight turn (its
   * reply could no longer land), drop the link, and go offline — but the
   * worktree survives until the grace expires.
   */
  private async detachForArchive(rootStreamId: string): Promise<void> {
    const inflight = this.revokeAllRoutes()
    this.activeTurnStream = undefined
    this.link = undefined
    this.linkGeneration += 1
    this.resetReconnectHandoff()
    await this.reconnectFallbackTask
    // Pull the next poll tick onto the probe cadence NOW — the pending tick was
    // scheduled with the slow socket-backstop delay (15 min), which would land
    // zero probes inside the grace window if the restore push is then missed.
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

  // --- Timers ---------------------------------------------------------------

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
    // Always first: while detached this is the reattach attempt (ensureLink
    // refuses to relink during the grace), and while linked it is the
    // missed-push backstop.
    await this.probeArchiveBackstop()
    if (!this.link) await this.ensureLink()
    if (!this.transport.socketConnected) await this.transport.connect()
    const claimed = await this.claimDrain()
    // shutdown() can land during the awaits above; re-arming then would leave
    // a live timer past teardown.
    if (!this.stopped) this.reschedulePoll(this.nextPollDelay(claimed))
  }

  /**
   * Socket up → slow backstop (pushes deliver work). Socket down → start at the
   * configured fast cadence and double per empty tick up to the cap, so an
   * active HTTP-only conversation stays snappy while an idle socketless session
   * can't burn the edge-request quota. Claimed work resets the backoff.
   */
  private nextPollDelay(claimed: boolean): number {
    // Detached-pending-restore: probe at a fixed cadence so a missed
    // bot:session_restored push still reattaches within the grace window. The
    // window bounds the total probes, so this cannot become a quota burn.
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

  // --- Helpers --------------------------------------------------------------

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

  /**
   * Hold a key for each sealed scratchpad this bot was granted, then advertise
   * the keyring. Under the default policy the one key already covers them and
   * this changes nothing; under the per-stream policy the key is minted here,
   * and until presence carries it the owner has nothing to re-wrap to.
   */
  private async keyGrantedStreams(streamIds: string[]): Promise<void> {
    for (const streamId of streamIds) await this.bik.ensureForStream(streamId)
    await this.advertiseKeyring()
  }

  /**
   * Give up the key held for a scratchpad this bot was revoked from, then
   * re-advertise. The server has already deleted the wraps only that key could
   * open, so holding it buys nothing — under the default policy there is no
   * such key and the shared one stays, which is the point of one key per host.
   */
  private async keyRevokedStream(streamId: string): Promise<void> {
    await this.bik.dropStream(streamId)
    await this.advertiseKeyring()
  }

  /**
   * Push presence when the held keyring is no longer what the server was last
   * told, and update the hello body so a reconnect re-announces the same set.
   * A key the server has not registered is one no wrap can be addressed to, so
   * this runs before the wraps that name it.
   */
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
      // Full capabilities on EVERY presence update: the server replaces stored
      // capabilities on a presence:update (it doesn't merge), so omitting the
      // session-control keys here would wipe what bot:hello advertised.
      capabilities: runtimeCapabilitiesFor(this.config.runtimeSessionId, this.delegate.sessionControl, {
        reactions: this.reactionsEnabled,
      }),
      manifest: effectiveRuntimeManifest(this.runtime.manifest, this.delegate.sessionControl),
      ...(statusText ? { statusText } : {}),
      // The keyring must ride every presence write too — an advertised set
      // replaces the stored one, so omitting it here clears what hello registered.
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
