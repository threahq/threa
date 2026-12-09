import * as socketIoClient from "socket.io-client"
import type { Socket } from "socket.io-client"
import { THREA_CALLBACK_TOKEN_HEADER, type SealedStepFrame } from "./sealed"
import {
  InvocationControlManager,
  parseCancellationReason,
  parseRevision,
  type ControlSyncResult,
  type InvocationControlState,
  type InvocationControlSyncRequest,
  type ObserveClaimParams,
  type ObservedClaimHandle,
} from "./invocation-control"
import { buildBotSocketUrl, isObject, parseWsHint, type WsHint } from "./ws-hint"
import type {
  BotDecisionPayload,
  BotE2eGrantPayload,
  BotE2eRevokePayload,
  BotHelloBootstrap,
  BotRuntimeTransportCallbacks,
  DelegationAvailableNudge,
  BotRuntimeTransportOptions,
  BotWriteAck,
  StepFrame,
} from "./types"

const DEFAULT_WS_ACK_TIMEOUT_MS = 5_000
const DEFAULT_RECONNECTION_DELAY_MAX_MS = 30_000
const DEFAULT_FETCH_TIMEOUT_MS = 30_000
const DEFAULT_STALE_SOCKET_REDIAL_MS = 3 * 60 * 1000

/**
 * Owns the `/bot` WebSocket and sends `presence`, `renew` and `steps` writes over it, falling back to HTTP only on a
 * missing ack or dead socket, since edge HTTP requests are billed. Other writes stay on the caller's HTTP client.
 */
export class BotRuntimeTransport {
  private readonly base: string
  private readonly workspaceId: string
  private readonly apiKey: string
  private readonly hello: BotRuntimeTransportOptions["hello"]
  private readonly beforeHello: BotRuntimeTransportOptions["beforeHello"]
  private readonly callbacks: BotRuntimeTransportCallbacks
  private readonly wsAckTimeoutMs: number
  private readonly reconnectionDelayMaxMs: number
  private readonly fetchTimeoutMs: number
  private readonly staleSocketRedialMs: number
  private readonly logFn: (message: string) => void

  private socket: Socket | undefined
  private connected = false
  private helloReady = false
  private helloInFlight = false
  private connecting = false
  private stopped = false
  private redialTimer: ReturnType<typeof setTimeout> | undefined
  /** When the current outage started: set at attach and on disconnect, cleared on connect. */
  private disconnectedAt: number | undefined
  /** The cursor echoed by the last hello ack; re-sent on the next hello so the bootstrap only replays unseen events. */
  private cursor: string | undefined
  private readonly controls: InvocationControlManager

  constructor(opts: BotRuntimeTransportOptions) {
    this.base = opts.baseUrl.replace(/\/$/, "")
    this.workspaceId = opts.workspaceId
    this.apiKey = opts.apiKey
    this.hello = opts.hello
    this.beforeHello = opts.beforeHello
    this.callbacks = opts.callbacks ?? {}
    this.wsAckTimeoutMs = opts.wsAckTimeoutMs ?? DEFAULT_WS_ACK_TIMEOUT_MS
    this.reconnectionDelayMaxMs = opts.reconnectionDelayMaxMs ?? DEFAULT_RECONNECTION_DELAY_MAX_MS
    this.fetchTimeoutMs = opts.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
    this.staleSocketRedialMs = opts.staleSocketRedialMs ?? DEFAULT_STALE_SOCKET_REDIAL_MS
    this.logFn = opts.log ?? (() => {})
    this.controls = new InvocationControlManager(
      {
        sync: (request) => this.syncObservedClaim(request),
        socketReady: () => this.socketConnected,
        log: this.logFn,
      },
      {
        retryDelayMs: opts.controlRetryDelayMs,
        minRenewDelayMs: opts.controlMinRenewDelayMs,
        scheduler: opts.controlScheduler,
      }
    )
  }

  /** Connected and the hello acked. */
  get socketConnected(): boolean {
    return this.connected && this.helloReady
  }

  /**
   * Resolves the WS hint and opens the socket; idempotent. A failed resolve leaves the socket closed until the next
   * `connect()`. A socket disconnected for longer than `staleSocketRedialMs` is torn down and redialed.
   */
  async connect(): Promise<void> {
    if (this.connecting || this.stopped) return
    if (this.socket) {
      if (this.connected) {
        if (!this.helloReady) this.sendHello()
        return
      }
      const outageMs = Date.now() - (this.disconnectedAt ?? Date.now())
      if (outageMs < this.staleSocketRedialMs) return
      this.logFn(`socket disconnected for ${Math.round(outageMs / 1000)}s; redialing from a fresh hint`)
      this.teardownSocket()
    }
    this.connecting = true
    try {
      let hint: WsHint | undefined
      try {
        hint = await this.resolveWsHint()
      } catch (error) {
        this.logFn(`ws hint resolve failed (staying on HTTP): ${summarize(error)}`)
      }
      if (hint) this.attachSocket(hint)
    } finally {
      this.connecting = false
    }
  }

  private attachSocket(hint: WsHint): void {
    if (this.socket || this.stopped) return
    let socket: Socket
    try {
      socket = socketIoClient.io(buildBotSocketUrl(hint), {
        path: hint.path,
        auth: { token: this.apiKey },
        transports: ["websocket"],
        reconnection: true,
        reconnectionDelayMax: this.reconnectionDelayMaxMs,
      })
    } catch (error) {
      this.logFn(`socket attach failed (HTTP only): ${summarize(error)}`)
      return
    }
    this.socket = socket
    this.disconnectedAt = Date.now()
    socket.on("connect", () => {
      this.connected = true
      this.helloReady = false
      this.disconnectedAt = undefined
      this.sendHello()
    })
    socket.on("disconnect", (reason: string) => {
      const wasReady = this.socketConnected
      this.connected = false
      this.helloReady = false
      this.helloInFlight = false
      this.disconnectedAt ??= Date.now()
      if (wasReady) this.callbacks.onDisconnected?.()
      this.controls.wake()
      if (reason === "io server disconnect") socket.connect()
    })
    socket.on("connect_error", (error: unknown) => {
      const wasReady = this.socketConnected
      this.connected = false
      this.helloReady = false
      this.helloInFlight = false
      this.disconnectedAt ??= Date.now()
      if (wasReady) this.callbacks.onDisconnected?.()
      this.controls.wake()
      this.logFn(`socket connect_error: ${summarize(error)}`)
    })
    socket.on("bot_invocation:available", () =>
      this.controls.enqueueAdapter(() => this.callbacks.onInvocationAvailable?.())
    )
    socket.on("bot_invocation:input_updated", (payload: unknown) => this.controls.hint(payload, false))
    socket.on("bot_invocation:cancelled", (payload: unknown) => this.controls.hint(payload, true))
    socket.on("delegation:available", (payload: unknown) =>
      this.callbacks.onDelegationAvailable?.(payload as DelegationAvailableNudge)
    )
    socket.on("bot_invocation:claimed", (payload: unknown) => this.callbacks.onInvocationClaimed?.(payload))
    socket.on("bot:active_actor_changed", (payload: unknown) => this.callbacks.onActiveActorChanged?.(payload))
    socket.on("bot:session_archived", (payload: unknown) => this.callbacks.onSessionArchived?.(payload))
    socket.on("bot:session_restored", (payload: unknown) => this.callbacks.onSessionRestored?.(payload))
    socket.on("decision:resolved", (payload: unknown) =>
      this.callbacks.onDecisionResolved?.(payload as BotDecisionPayload)
    )
    socket.on("decision:cancelled", (payload: unknown) =>
      this.callbacks.onDecisionCancelled?.(payload as BotDecisionPayload)
    )
    socket.on("bot:e2e_grant", (payload: unknown) => this.callbacks.onE2eGrant?.(payload as BotE2eGrantPayload))
    socket.on("bot:e2e_revoke", (payload: unknown) => this.callbacks.onE2eRevoke?.(payload as BotE2eRevokePayload))
    socket.on("bot:resync", () => {
      this.callbacks.onResync?.()
      this.teardownSocket()
      void this.connect()
    })
  }

  /** (Re)announce this instance + capabilities and pull the bootstrap snapshot. */
  sendHello(): void {
    const socket = this.socket
    if (!socket || this.helloInFlight) return
    this.helloInFlight = true
    this.beforeHello?.(this.hello)
    socket
      .timeout(this.wsAckTimeoutMs)
      .emit(
        "bot:hello",
        { ...this.hello, ...(this.cursor ? { sinceCursor: this.cursor } : {}) },
        (error: unknown, ack: unknown) => {
          if (socket !== this.socket) return
          this.helloInFlight = false
          if (error || !isObject(ack) || ack.ok !== true) {
            let reason = "no ack"
            if (error) reason = summarize(error)
            else if (isObject(ack)) reason = String(ack.error)
            this.logFn(`bot:hello rejected: ${reason}`)
            this.teardownSocket()
            this.scheduleRedial()
            return
          }
          this.helloReady = true
          if (typeof ack.serverGeneratedAt === "string") this.cursor = ack.serverGeneratedAt
          const bootstrap: BotHelloBootstrap = {
            serverGeneratedAt: typeof ack.serverGeneratedAt === "string" ? ack.serverGeneratedAt : undefined,
            ...(typeof ack.botId === "string" ? { botId: ack.botId } : {}),
            availableInvocations: Array.isArray(ack.availableInvocations) ? ack.availableInvocations : [],
            ownedClaims: Array.isArray(ack.ownedClaims) ? ack.ownedClaims : [],
            e2eGrantedStreamIds: Array.isArray(ack.e2eGrantedStreamIds)
              ? ack.e2eGrantedStreamIds.filter((id): id is string => typeof id === "string")
              : [],
          }
          void this.controls.bootstrap(Array.isArray(ack.recentCancellations) ? ack.recentCancellations : [], () =>
            this.callbacks.onBootstrap?.(bootstrap)
          )
        }
      )
  }

  /** Tear the socket down (idempotent). After this the transport is HTTP-only and won't reconnect. */
  disconnect(): void {
    this.stopped = true
    if (this.redialTimer) clearTimeout(this.redialTimer)
    this.redialTimer = undefined
    this.controls.stop()
    this.teardownSocket()
  }

  private scheduleRedial(): void {
    if (this.stopped || this.redialTimer) return
    this.redialTimer = setTimeout(() => {
      this.redialTimer = undefined
      void this.connect()
    }, this.reconnectionDelayMaxMs)
  }

  /** Drop the current socket without stopping the transport — the next `connect()` dials fresh. */
  private teardownSocket(): void {
    const wasReady = this.socketConnected
    this.connected = false
    this.helloReady = false
    this.helloInFlight = false
    this.disconnectedAt = undefined
    if (wasReady) this.callbacks.onDisconnected?.()
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      try {
        socket.removeAllListeners()
        socket.disconnect()
      } catch {}
    }
  }

  /** Own renewal and control synchronization for a claimed invocation. */
  observeClaim(params: ObserveClaimParams): ObservedClaimHandle {
    return this.controls.observe(params)
  }

  /** Best-effort: failures are logged and dropped. Returns true when at least one frame was confirmed accepted. */
  async recordSteps(
    invocationId: string,
    claimToken: string,
    steps: StepFrame[],
    statusText?: string,
    instanceId: string = this.hello.instanceId
  ): Promise<boolean> {
    if (steps.length === 0) return false
    const keyed = steps.map((step) => ({ ...step, clientStepId: step.clientStepId ?? crypto.randomUUID() }))
    const { sent, ack } = await this.emitWrite("bot:invocation:steps", {
      invocationId,
      instanceId,
      claimToken,
      steps: keyed,
      ...(statusText ? { statusText } : {}),
    })
    if (ack) {
      if (!ack.ok) this.logFn(`steps rejected (${ack.code ?? "?"}): ${ack.message ?? ""}`)
      return ack.ok
    }
    if (sent) {
      this.logFn("steps ack timed out; relying on the in-flight frame (no HTTP retry)")
      return false
    }
    return this.httpRecordStepsFallback(invocationId, claimToken, keyed, statusText, instanceId)
  }

  /** {@link recordSteps} for E2E turns, authed by the per-claim callback token. `stepId` is the idempotency key. */
  async recordSealedSteps(invocationId: string, callbackToken: string, steps: SealedStepFrame[]): Promise<boolean> {
    if (steps.length === 0) return false
    const { sent, ack } = await this.emitWrite("bot:invocation:sealed-steps", {
      invocationId,
      callbackToken,
      steps,
    })
    if (ack) {
      if (!ack.ok) this.logFn(`sealed steps rejected (${ack.code ?? "?"}): ${ack.message ?? ""}`)
      return ack.ok
    }
    if (sent) {
      this.logFn("sealed steps ack timed out; relying on the in-flight frame (no HTTP retry)")
      return false
    }
    return this.httpRecordSealedStepsFallback(invocationId, callbackToken, steps)
  }

  /**
   * A missing ack, dead socket or any non-`NOT_FOUND` error retries over HTTP. `notFound` means the claim is gone;
   * `renewed` is true only when the server confirmed the extension.
   */
  async renewClaim(
    invocationId: string,
    claimToken: string,
    claimTtlSeconds: number,
    instanceId: string = this.hello.instanceId
  ): Promise<{ notFound: boolean; renewed: boolean }> {
    const { ack } = await this.emitWrite("bot:invocation:renew", {
      invocationId,
      instanceId,
      claimToken,
      claimTtlSeconds,
    })
    if (ack) {
      if (ack.ok) return { notFound: false, renewed: true }
      if (ack.code === "NOT_FOUND") return { notFound: true, renewed: false }
      this.logFn(`renew rejected (${ack.code ?? "?"}); retrying over HTTP`)
    }
    return this.httpRenewFallback(invocationId, claimToken, claimTtlSeconds, instanceId)
  }

  /** `body` is the HTTP `/bot-runtime/presence` payload; falls back to HTTP when the socket can't ack. */
  async updatePresence(body: Record<string, unknown>): Promise<void> {
    const { ack } = await this.emitWrite("bot:presence:update", body)
    if (ack) {
      if (!ack.ok) this.logFn(`presence rejected (${ack.code ?? "?"}): ${ack.message ?? ""}`)
      return
    }
    await this.httpPresenceFallback(body)
  }

  /** `sent: false`: the frame never left, so an HTTP retry is safe. `sent: true, ack: null`: in flight but unacked. */
  private emitWrite(
    event: string,
    payload: unknown,
    signal?: AbortSignal,
    timeoutMs = this.wsAckTimeoutMs
  ): Promise<{ sent: boolean; ack: BotWriteAck | null; aborted?: boolean }> {
    const socket = this.socket
    if (signal?.aborted) return Promise.resolve({ sent: false, ack: null, aborted: true })
    if (!socket || !this.connected || !this.helloReady) return Promise.resolve({ sent: false, ack: null })
    return new Promise((resolve) => {
      let settled = false
      const onAbort = () => done({ sent: true, ack: null, aborted: true })
      const done = (result: { sent: boolean; ack: BotWriteAck | null; aborted?: boolean }) => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", onAbort)
        resolve(result)
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      try {
        socket.timeout(timeoutMs).emit(event, payload, (err: unknown, ack: unknown) => {
          done({ sent: true, ack: err ? null : normalizeAck(ack) })
        })
      } catch (error) {
        this.logFn(`socket emit ${event} threw: ${summarize(error)}`)
        done({ sent: false, ack: null })
      }
    })
  }

  /** The wsUrl hint is served by the edge workspace-router at `/api/workspaces/:id/config` (NOT /api/v1). */
  async resolveWsHint(): Promise<WsHint | undefined> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.fetchTimeoutMs)
    try {
      const res = await fetch(`${this.base}/api/workspaces/${this.workspaceId}/config`, {
        method: "GET",
        signal: controller.signal,
        headers: { Authorization: `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
      })
      if (!res.ok) return undefined
      const body = (await res.json()) as { wsUrl?: string }
      return parseWsHint({ url: body.wsUrl })
    } finally {
      clearTimeout(timeout)
    }
  }

  private async httpRecordStepsFallback(
    invocationId: string,
    claimToken: string,
    steps: StepFrame[],
    statusText: string | undefined,
    instanceId: string
  ): Promise<boolean> {
    let accepted = false
    for (const step of steps) {
      try {
        const response = await this.httpRequest(this.v1Path(`/bot-invocations/${invocationId}/steps`), {
          method: "POST",
          body: JSON.stringify({
            instanceId,
            claimToken,
            stepType: step.stepType,
            content: step.content,
            ...(step.clientStepId ? { clientStepId: step.clientStepId } : {}),
            ...(step.phase ? { phase: step.phase } : {}),
            ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
            ...(statusText ? { statusText } : {}),
          }),
        })
        if (response.ok) accepted = true
        else this.logFn(`step HTTP fallback rejected (${response.status})`)
      } catch (error) {
        this.logFn(`step HTTP fallback failed: ${summarize(error)}`)
      }
    }
    return accepted
  }

  private async httpRecordSealedStepsFallback(
    invocationId: string,
    callbackToken: string,
    steps: SealedStepFrame[]
  ): Promise<boolean> {
    let accepted = false
    for (const step of steps) {
      try {
        const response = await this.httpRequest(this.v1Path(`/bot-invocations/${invocationId}/sealed-steps`), {
          method: "POST",
          headers: { [THREA_CALLBACK_TOKEN_HEADER]: callbackToken },
          body: JSON.stringify(step),
        })
        if (response.ok) accepted = true
        else this.logFn(`step HTTP fallback rejected (${response.status})`)
      } catch (error) {
        this.logFn(`sealed step HTTP fallback failed: ${summarize(error)}`)
      }
    }
    return accepted
  }

  private async httpRenewFallback(
    invocationId: string,
    claimToken: string,
    claimTtlSeconds: number,
    instanceId: string
  ): Promise<{ notFound: boolean; renewed: boolean }> {
    try {
      const res = await this.httpRequest(this.v1Path(`/bot-invocations/${invocationId}/renew`), {
        method: "POST",
        body: JSON.stringify({ instanceId, claimToken, claimTtlSeconds }),
      })
      if (res.status === 404) return { notFound: true, renewed: false }
      if (!res.ok) this.logFn(`renew HTTP fallback ${res.status}`)
      return { notFound: false, renewed: res.ok }
    } catch (error) {
      this.logFn(`renew HTTP fallback failed: ${summarize(error)}`)
      return { notFound: false, renewed: false }
    }
  }

  private async syncObservedClaim(request: InvocationControlSyncRequest): Promise<ControlSyncResult> {
    const payload = {
      invocationId: request.invocationId,
      instanceId: request.instanceId ?? this.hello.instanceId,
      claimToken: request.claimToken,
      claimTtlSeconds: request.claimTtlSeconds,
      knownSourceRevision: request.knownSourceRevision,
      ...(request.restartRequiredRevision === undefined
        ? {}
        : { restartRequiredRevision: request.restartRequiredRevision }),
    }
    const ws = await this.emitWrite(
      "bot:invocation:renew",
      payload,
      request.signal,
      Math.min(this.wsAckTimeoutMs, request.ackTimeoutMs)
    )
    if (request.signal.aborted || ws.aborted) return { kind: "aborted" }
    if (ws.ack?.ok) {
      const parsed = parseControlState(ws.ack.data, request.invocationId, request.minimumSourceRevision)
      if (parsed) return { kind: "control", state: parsed }
      this.logFn(`control state rejected over WS (${request.invocationId}); retrying over HTTP`)
    } else if (ws.ack?.code === "NOT_FOUND") {
      return { kind: "not_found" }
    } else if (ws.ack) {
      this.logFn(`control renew rejected over WS (${ws.ack.code ?? "?"}); retrying over HTTP`)
    }
    if (request.signal.aborted) return { kind: "aborted" }
    try {
      const res = await this.httpRequest(
        this.v1Path(`/bot-invocations/${request.invocationId}/renew`),
        {
          method: "POST",
          body: JSON.stringify({
            instanceId: payload.instanceId,
            claimToken: payload.claimToken,
            claimTtlSeconds: payload.claimTtlSeconds,
            knownSourceRevision: request.knownSourceRevision,
            ...(request.restartRequiredRevision === undefined
              ? {}
              : { restartRequiredRevision: request.restartRequiredRevision }),
          }),
        },
        request.signal
      )
      if (request.signal.aborted) return { kind: "aborted" }
      if (res.status === 404) return { kind: "not_found" }
      if (!res.ok) return { kind: "retry" }
      const body = (await res.json()) as unknown
      const parsed = isObject(body)
        ? parseControlState(body.data, request.invocationId, request.minimumSourceRevision)
        : undefined
      return parsed ? { kind: "control", state: parsed } : { kind: "retry" }
    } catch {
      return request.signal.aborted ? { kind: "aborted" } : { kind: "retry" }
    }
  }

  private async httpPresenceFallback(body: Record<string, unknown>): Promise<void> {
    try {
      await this.httpRequest(this.v1Path("/bot-runtime/presence"), { method: "POST", body: JSON.stringify(body) })
    } catch (error) {
      this.logFn(`presence HTTP fallback failed: ${summarize(error)}`)
    }
  }

  private v1Path(suffix: string): string {
    return `/api/v1/workspaces/${this.workspaceId}${suffix}`
  }

  private async httpRequest(path: string, init: RequestInit, callerSignal?: AbortSignal): Promise<Response> {
    const controller = new AbortController()
    const onCallerAbort = () => controller.abort()
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true })
    if (callerSignal?.aborted) controller.abort()
    const timeout = setTimeout(() => controller.abort(), this.fetchTimeoutMs)
    try {
      return await fetch(`${this.base}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          ...init.headers,
        },
      })
    } finally {
      clearTimeout(timeout)
      callerSignal?.removeEventListener("abort", onCallerAbort)
    }
  }
}

function parseControlState(
  value: unknown,
  expectedInvocationId: string,
  minimumSourceRevision: number
): InvocationControlState | undefined {
  if (!isObject(value) || value.invocationId !== expectedInvocationId) return
  const sourceRevision = parseRevision(value.sourceRevision)
  if (sourceRevision === undefined) return
  if (value.status === "active" && typeof value.claimExpiresAt === "string") {
    if (!Number.isFinite(Date.parse(value.claimExpiresAt))) return
    if (value.update !== undefined) {
      if (!isObject(value.update) || parseRevision(value.update.sourceRevision) !== sourceRevision) return
    }
    return {
      invocationId: expectedInvocationId,
      status: "active",
      claimExpiresAt: value.claimExpiresAt,
      sourceRevision,
      ...(value.update === undefined ? {} : { update: value.update }),
    }
  }
  const reason = parseCancellationReason(value.reason)
  if (
    value.status === "cancelled" &&
    value.claimExpiresAt === null &&
    sourceRevision >= minimumSourceRevision &&
    reason
  ) {
    return { invocationId: expectedInvocationId, status: "cancelled", claimExpiresAt: null, sourceRevision, reason }
  }
  return
}

function normalizeAck(ack: unknown): BotWriteAck | null {
  if (!isObject(ack) || typeof ack.ok !== "boolean") return null
  return {
    ok: ack.ok,
    data: isObject(ack.data) ? ack.data : undefined,
    code: typeof ack.code === "string" ? ack.code : undefined,
    message: typeof ack.message === "string" ? ack.message : undefined,
  }
}

function summarize(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200)
}
