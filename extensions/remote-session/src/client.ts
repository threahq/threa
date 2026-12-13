import {
  THREA_CALLBACK_TOKEN_HEADER,
  uploadFileInParts,
  type CreateDecisionRequestBody,
  type LargeUploadFile,
  type DecisionRequest,
  type AttachmentRef,
  type ProvisionedWrap,
  type SealedReplyBody,
  type SealingState,
} from "@threahq/bot-runtime-client"

const FETCH_TIMEOUT_MS = 30_000

/** `attachmentIds` are the E2E rows the server binds to the message; per-file keys ride only inside the sealed `attachmentRefs`. */
export type SealedWireReply = SealedReplyBody & { attachmentIds?: string[] }

export interface RuntimeSessionLink {
  linkId: string
  rootStreamId: string
  activeStreamId: string
  runtimeSessionId: string
  streamUrlPath: string
  /** The linked scratchpad's encryption state (create echoes the request; resume reports the actual state). */
  e2eEnabled?: boolean
}

export interface StartableRuntimeSession {
  rootStreamId: string
  instanceId: string
  runtimeSessionId: string
  runtimeKind: string
  displayName: string | null
  model?: string | null
}

export interface BriefSessionBody {
  instanceId: string
  runtimeSessionId: string
  content: string
  thread?: { anchorId: string; displayName: string }
}

export interface BriefedSession {
  invocationId: string
  /** Where the turn answers: the thread the brief opened, else the session's active stream. */
  streamId: string
}

export interface ExternalHistoryMessage {
  messageId: string
  role: "user" | "assistant"
  authorId: string
  authorType: string
  authorDisplayName?: string
  contentMarkdown: string
  createdAt: string
}

export interface AttachmentSummary {
  id: string
  filename: string
  mimeType: string
  sizeBytes: number
}

/** A partial `GET /streams/:id/messages` row. */
export interface StreamMessageSummary {
  id: string
  attachments?: AttachmentSummary[]
}

export interface ClaimedInvocation {
  id: string
  workspaceId: string
  rootStreamId: string
  activeStreamId: string
  sourceMessageId: string
  sourceRevision: number
  responseStreamId: string
  actor: { type: "bot"; id: string; slug: string }
  trigger: string
  requiredCapability: string
  promptMarkdown: string
  authorUserId: string
  mentionedActorSlugs: string[]
  claimToken: string
  claimExpiresAt: string
  runtimeSessionId: string | null
  metadata: Record<string, unknown>
  context?: { kind: "inline"; messages: ExternalHistoryMessage[] }
  /** Present on a sealed (E2E) claim as delivered by the server; consumed and cleared by hydration. */
  sealedContext?: unknown
  /** Present on a session-control claim on an E2E stream: SSK wraps to seal the command ack. */
  sealedAck?: unknown
  /** Derived from `sealedContext` at claim time; carries the stream key + binding for sealing replies/steps. */
  sealing?: SealingState
  /** Attachment refs opened from the sealed trigger/history payloads at claim time — download + decrypt is the turn's job. */
  sealedAttachments?: { prompt: AttachmentRef[]; history: AttachmentRef[] }
}

export type RuntimeOriginClaimedInvocation = Omit<ClaimedInvocation, "sourceMessageId" | "trigger"> & {
  trigger: "runtime-origin"
  sourceMessageId: null
}

export type RoutedInvocation = ClaimedInvocation | RuntimeOriginClaimedInvocation

export interface AdoptRuntimeRunInput {
  responseStreamId: string
  externalRunId: string
  attachmentRequestId: string
}

export type AdoptRuntimeRunResponse =
  | { status: "claimed"; invocation: RuntimeOriginClaimedInvocation }
  | { status: "completed" | "failed" | "cancelled" | "parked"; invocationId: string }

export class ThreaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The server's structured error `code` (e.g. `E2E_STREAM_PLAINTEXT_UNSUPPORTED`), when the body was JSON. */
    readonly code?: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = "ThreaApiError"
  }
}

function retryDelayMs(headers: Headers): number | undefined {
  const retryAfter = headers.get("Retry-After")?.trim()
  if (retryAfter) {
    const delay = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
    if (Number.isFinite(delay)) return Math.max(0, delay)
  }
  const reset = headers.get("RateLimit-Reset")?.trim()
  if (reset && /^\d+$/.test(reset)) {
    const delay = Number(reset) * 1000
    if (Number.isFinite(delay)) return delay
  }
  return undefined
}

export interface ThreaClientOptions {
  baseUrl: string
  workspaceId: string
  apiKey: string
  fetchTimeoutMs?: number
}

export class ThreaClient {
  constructor(private readonly opts: ThreaClientOptions) {}

  private get base(): string {
    return this.opts.baseUrl.replace(/\/$/, "")
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController()
    const abortFromCaller = () => controller.abort(init?.signal?.reason)
    if (init?.signal?.aborted) abortFromCaller()
    else init?.signal?.addEventListener("abort", abortFromCaller, { once: true })
    const timeout = setTimeout(() => controller.abort(), this.opts.fetchTimeoutMs ?? FETCH_TIMEOUT_MS)
    try {
      return await this.requestWithin<T>(path, init, controller.signal)
    } finally {
      clearTimeout(timeout)
      init?.signal?.removeEventListener("abort", abortFromCaller)
    }
  }

  private async requestWithin<T>(path: string, init: RequestInit | undefined, signal: AbortSignal): Promise<T> {
    const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData
    const response = await fetch(`${this.base}${path}`, {
      ...init,
      signal,
      headers: {
        Authorization: `Bearer ${this.opts.apiKey}`,
        ...(isFormData ? {} : { "Content-Type": "application/json" }),
        ...init?.headers,
      },
    })
    if (!response.ok) {
      let code: string | undefined
      let serverMessage: string | undefined
      if (response.headers.get("content-type")?.includes("application/json")) {
        try {
          const body = (await response.text()).slice(0, 2000)
          const parsed = JSON.parse(body) as { code?: unknown; error?: unknown }
          if (typeof parsed.code === "string") code = parsed.code
          if (typeof parsed.error === "string") serverMessage = parsed.error
        } catch {
          code = undefined
        }
      }
      const detail = [code, serverMessage].filter(Boolean).join(" — ")
      throw new ThreaApiError(
        `Threa API ${response.status}${detail ? ` (${detail})` : `: ${response.statusText}`}`,
        response.status,
        code,
        retryDelayMs(response.headers)
      )
    }
    if (response.status === 204) return undefined as T
    return (await response.json()) as T
  }

  private workspacePath(suffix: string): string {
    return `/api/v1/workspaces/${this.opts.workspaceId}${suffix}`
  }

  /** The authenticated principal; `kind` is `"bot"` or `"user"`. */
  async getMe(): Promise<{ kind: string }> {
    const body = await this.request<{ data: { kind: string } }>(this.workspacePath("/me"))
    return body.data
  }

  async createSession(body: Record<string, unknown>): Promise<RuntimeSessionLink> {
    const result = await this.request<{ data: RuntimeSessionLink }>(this.workspacePath("/bot-runtime/sessions"), {
      method: "POST",
      body: JSON.stringify(body),
    })
    return result.data
  }

  /** Starts a turn on a linked session; with `thread`, the bot opens a thread on `anchorId` and the turn answers there. */
  async briefSession(body: BriefSessionBody): Promise<BriefedSession> {
    const result = await this.request<{ data: BriefedSession }>(this.workspacePath("/bot-runtime/sessions/brief"), {
      method: "POST",
      body: JSON.stringify(body),
    })
    return result.data
  }

  async adoptRuntimeRun(
    body: AdoptRuntimeRunInput & { instanceId: string; runtimeSessionId: string; claimTtlSeconds: number }
  ): Promise<AdoptRuntimeRunResponse> {
    const result = await this.request<{ data: AdoptRuntimeRunResponse }>(this.workspacePath("/bot-invocations/adopt"), {
      method: "POST",
      body: JSON.stringify(body),
    })
    return result.data
  }

  async claim(body: Record<string, unknown>): Promise<ClaimedInvocation | null> {
    const result = await this.request<{ data: ClaimedInvocation | null }>(
      this.workspacePath("/bot-invocations/claim"),
      { method: "POST", body: JSON.stringify(body) }
    )
    return result.data
  }

  async complete(invocationId: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    await this.request(this.workspacePath(`/bot-invocations/${invocationId}/complete`), {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    })
  }

  async fail(invocationId: string, body: Record<string, unknown>): Promise<void> {
    await this.request(this.workspacePath(`/bot-invocations/${invocationId}/fail`), {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  async sendMessage(streamId: string, body: Record<string, unknown>): Promise<{ id: string }> {
    const result = await this.request<{ data?: { id?: string } }>(this.workspacePath(`/streams/${streamId}/messages`), {
      method: "POST",
      body: JSON.stringify(body),
    })
    const id = result?.data?.id
    if (typeof id !== "string" || !id) throw new Error(`Threa API returned no message id for stream ${streamId}`)
    return { id }
  }

  async sendInvocationMessage(invocationId: string, body: Record<string, unknown>): Promise<void> {
    await this.request(this.workspacePath(`/bot-invocations/${invocationId}/messages`), {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  async sendSealedMessage(invocationId: string, callbackToken: string, body: SealedWireReply): Promise<void> {
    await this.request(this.workspacePath(`/bot-invocations/${invocationId}/sealed-messages`), {
      method: "POST",
      headers: { [THREA_CALLBACK_TOKEN_HEADER]: callbackToken },
      body: JSON.stringify(body),
    })
  }

  /** The bot owner's active encryption key (public half). 404 = the owner has not set up encryption. */
  async getOwnerE2eKey(): Promise<{ keyId: string; publicKey: string }> {
    const body = await this.request<{ data: { keyId: string; publicKey: string } }>(
      this.workspacePath("/bot-runtime/owner-e2e-key")
    )
    return body.data
  }

  /** Phase two of harness-created E2E scratchpads: store the generation-0 stream-key wraps. */
  async provisionStreamKeyWraps(
    streamId: string,
    body: { keyGeneration: number; wraps: ProvisionedWrap[] }
  ): Promise<void> {
    await this.request(this.workspacePath(`/streams/${streamId}/e2e/key-wraps`), {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  /** Complete a sealed turn with its final sealed reply — or silently (`noResponse`). Callback-token auth. */
  async completeSealed(
    invocationId: string,
    callbackToken: string,
    body: ({ reply: SealedWireReply } | { noResponse: true }) & { sourceRevision: number },
    signal?: AbortSignal
  ): Promise<void> {
    await this.request(this.workspacePath(`/bot-invocations/${invocationId}/sealed-complete`), {
      method: "POST",
      headers: { [THREA_CALLBACK_TOKEN_HEADER]: callbackToken },
      body: JSON.stringify(body),
      signal,
    })
  }

  /** Bot key only. */
  async requestDecision(streamId: string, body: CreateDecisionRequestBody): Promise<DecisionRequest> {
    const result = await this.request<{ data: DecisionRequest }>(this.workspacePath(`/streams/${streamId}/decisions`), {
      method: "POST",
      body: JSON.stringify(body),
    })
    return result.data
  }

  /** Idempotent. Requires `messages:write`. */
  async setReaction(messageId: string, emoji: string, present: boolean): Promise<void> {
    await this.request(this.workspacePath(`/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`), {
      method: present ? "PUT" : "DELETE",
    })
  }

  /** 404 once the decision is out of the caller's scope. */
  async getDecision(decisionId: string): Promise<DecisionRequest> {
    const result = await this.request<{ data: DecisionRequest }>(this.workspacePath(`/decisions/${decisionId}`))
    return result.data
  }

  async cancelDecision(decisionId: string): Promise<DecisionRequest> {
    const result = await this.request<{ data: DecisionRequest }>(
      this.workspacePath(`/decisions/${decisionId}/cancel`),
      { method: "POST" }
    )
    return result.data
  }

  /** The newest window of messages. Requires `messages:read` and `streams:read`. */
  async listStreamMessages(streamId: string, query: { limit?: number } = {}): Promise<StreamMessageSummary[]> {
    const suffix = query.limit ? `?limit=${query.limit}` : ""
    const body = await this.request<{ data: StreamMessageSummary[] }>(
      this.workspacePath(`/streams/${streamId}/messages${suffix}`)
    )
    return body.data
  }

  /** Presence over HTTP, for a supervisor holding it while no session runs. */
  async updatePresence(body: Record<string, unknown>): Promise<void> {
    await this.request(this.workspacePath("/bot-runtime/presence"), { method: "POST", body: JSON.stringify(body) })
  }

  /** Sessions Threa linked for this starter whose process has not posted presence yet. */
  async listStartableSessions(starterInstanceId: string): Promise<StartableRuntimeSession[]> {
    const query = new URLSearchParams({ starterInstanceId })
    const body = await this.request<{ data: StartableRuntimeSession[] }>(
      this.workspacePath(`/bot-runtime/sessions/startable?${query}`)
    )
    return body.data
  }

  /** Ends a session that never started and tells its scratchpad why. 409 once it has presence; 404 once it is gone. */
  async reportSessionStartFailed(body: {
    instanceId: string
    runtimeSessionId: string
    message: string
  }): Promise<void> {
    await this.request(this.workspacePath("/bot-runtime/sessions/start-failed"), {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  /** `archivedAt` for a stream, or null while it is live. Requires `streams:read`. */
  async getStreamArchivedAt(streamId: string): Promise<string | null> {
    return (await this.getStream(streamId)).archivedAt
  }

  /** Requires `streams:read`. */
  async getStream(streamId: string): Promise<{ archivedAt: string | null; e2eEnabled: boolean }> {
    const body = await this.request<{ data: { archivedAt?: string | null; e2eEnabled?: boolean } }>(
      this.workspacePath(`/streams/${streamId}`)
    )
    return { archivedAt: body.data?.archivedAt ?? null, e2eEnabled: body.data?.e2eEnabled === true }
  }

  /** Short-lived signed download URL for an attachment. Requires `attachments:read`. */
  async getAttachmentDownloadUrl(attachmentId: string): Promise<string> {
    const body = await this.request<{ data: { url: string } }>(this.workspacePath(`/attachments/${attachmentId}/url`))
    return body.data.url
  }

  /** Expects a multipart `file` field. Requires `attachments:write`. */
  async uploadAttachment(form: FormData): Promise<AttachmentSummary> {
    const body = await this.request<{ data: AttachmentSummary }>(this.workspacePath("/attachments"), {
      method: "POST",
      body: form,
    })
    return body.data
  }

  /** For files over the single-request limit: uploads from disk in parts. Requires `attachments:write`. */
  uploadLargeAttachment(file: LargeUploadFile): Promise<AttachmentSummary> {
    return uploadFileInParts({ workspaceUrl: `${this.base}${this.workspacePath("")}`, apiKey: this.opts.apiKey }, file)
  }
}
