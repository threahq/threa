import { logger, responseJsonOrNull } from "@threahq/backend-common"
import { MethodLimiter, SlackRateLimitedError } from "./limiter"
import {
  slackResponseSchemas,
  type SlackConversation,
  type SlackMessage,
  type SlackMethod,
  type SlackPage,
  type SlackResponse,
  type SlackUser,
} from "./types"

const REQUEST_TIMEOUT_MS = 30_000
/** Used only when a 429 arrives without a readable `Retry-After`, which Slack documents it always sends. */
const MISSING_RETRY_AFTER_MS = 30_000
const DEAD_TOKEN_CODES = new Set(["invalid_auth", "token_revoked", "account_inactive"])
/** Channels only: the bridge holds no DM or group DM scope, and Slack answers `missing_scope` to `im` or `mpim`. */
const CONVERSATION_TYPES = "public_channel,private_channel"

/** Slack answered `ok: false`; `code` is its `error` string, such as `not_in_channel`. */
export class SlackApiError extends Error {
  constructor(
    readonly method: SlackMethod,
    readonly code: string
  ) {
    super(`Slack ${method} failed: ${code}`)
    this.name = "SlackApiError"
  }
}

/** Slack answered with a non-2xx status other than 429, or a body that is not the documented shape. Transient. */
export class SlackHttpError extends Error {
  constructor(
    readonly method: SlackMethod,
    readonly status: number
  ) {
    super(`Slack ${method} answered HTTP ${status}`)
    this.name = "SlackHttpError"
  }
}

/** The token can never work again: delete it and revoke its user's keys. */
export function isDeadTokenError(error: unknown): error is SlackApiError {
  return error instanceof SlackApiError && DEAD_TOKEN_CODES.has(error.code)
}

type Params = Record<string, string | number | boolean | undefined>

type Auth = { kind: "bearer"; token: string } | { kind: "basic"; clientId: string; clientSecret: string }

interface SlackAnswer<M extends SlackMethod> {
  body: SlackResponse<M>
  scopes: string | null
}

function page<T>(items: T[], metadata: { next_cursor?: string } | undefined): SlackPage<T> {
  return { items, nextCursor: metadata?.next_cursor ? metadata.next_cursor : null }
}

/**
 * The Slack Web API: form-encoded POSTs to `<baseUrl>/api/<method>` (/apis/web-api), each through the method limiter.
 * Tokens travel only in the Authorization header and never appear in an error or a log line.
 */
export class SlackClient {
  private readonly baseUrl: string
  private readonly limiter: MethodLimiter

  /** `baseUrl` is Slack's own unless a test points the client at a fake. */
  constructor(options: { baseUrl?: string; limiter: MethodLimiter }) {
    this.baseUrl = (options.baseUrl ?? "https://slack.com").replace(/\/$/, "")
    this.limiter = options.limiter
  }

  /** `scopes` is what the token was granted, from the `X-OAuth-Scopes` header on Slack's answer; null without one. */
  async authTest(token: string): Promise<SlackResponse<"auth.test"> & { scopes: string | null }> {
    const { body, scopes } = await this.answer("auth.test", { kind: "bearer", token }, {})
    return { ...body, scopes }
  }

  /** A single-use `wss://` URL for one Socket Mode connection, opened with the app-level token. */
  async appsConnectionsOpen(appToken: string): Promise<string> {
    const response = await this.call("apps.connections.open", { kind: "bearer", token: appToken }, {})
    return response.url
  }

  oauthV2Access(params: {
    clientId: string
    clientSecret: string
    code: string
    redirectUri: string
  }): Promise<SlackResponse<"oauth.v2.access">> {
    return this.call(
      "oauth.v2.access",
      { kind: "basic", clientId: params.clientId, clientSecret: params.clientSecret },
      { code: params.code, redirect_uri: params.redirectUri }
    )
  }

  async usersInfo(token: string, userId: string): Promise<SlackUser> {
    const response = await this.call("users.info", { kind: "bearer", token }, { user: userId, include_locale: true })
    return response.user
  }

  async usersList(token: string, cursor: string | null): Promise<SlackPage<SlackUser>> {
    const response = await this.call(
      "users.list",
      { kind: "bearer", token },
      { cursor: cursor ?? undefined, limit: 200, include_locale: true }
    )
    return page(response.members, response.response_metadata)
  }

  /** The public and private channels the token's user is a member of. */
  async usersConversations(token: string, cursor: string | null): Promise<SlackPage<SlackConversation>> {
    const response = await this.call(
      "users.conversations",
      { kind: "bearer", token },
      { types: CONVERSATION_TYPES, exclude_archived: true, limit: 200, cursor: cursor ?? undefined }
    )
    return page(response.channels, response.response_metadata)
  }

  async conversationsInfo(token: string, channelId: string): Promise<SlackConversation> {
    const response = await this.call("conversations.info", { kind: "bearer", token }, { channel: channelId })
    return response.channel
  }

  /** Newest first, as Slack returns them; `oldest` and `latest` are both exclusive. */
  async conversationsHistory(
    token: string,
    params: { channel: string; oldest?: string; latest?: string; cursor: string | null }
  ): Promise<SlackPage<SlackMessage>> {
    const response = await this.call(
      "conversations.history",
      { kind: "bearer", token },
      {
        channel: params.channel,
        oldest: params.oldest,
        latest: params.latest,
        limit: 200,
        cursor: params.cursor ?? undefined,
      }
    )
    return page(response.messages, response.response_metadata)
  }

  /** The thread's parent first, then its replies oldest first; `oldest` is exclusive. */
  async conversationsReplies(
    token: string,
    params: { channel: string; ts: string; oldest?: string; cursor: string | null }
  ): Promise<SlackPage<SlackMessage>> {
    const response = await this.call(
      "conversations.replies",
      { kind: "bearer", token },
      { channel: params.channel, ts: params.ts, oldest: params.oldest, limit: 200, cursor: params.cursor ?? undefined }
    )
    return page(response.messages, response.response_metadata)
  }

  async conversationsMembers(token: string, channelId: string, cursor: string | null): Promise<SlackPage<string>> {
    const response = await this.call(
      "conversations.members",
      { kind: "bearer", token },
      { channel: channelId, limit: 200, cursor: cursor ?? undefined }
    )
    return page(response.members, response.response_metadata)
  }

  private async call<M extends SlackMethod>(method: M, auth: Auth, params: Params): Promise<SlackResponse<M>> {
    return (await this.answer(method, auth, params)).body
  }

  private answer<M extends SlackMethod>(method: M, auth: Auth, params: Params): Promise<SlackAnswer<M>> {
    return this.limiter.run(method, () => this.request(method, auth, params))
  }

  private async request<M extends SlackMethod>(method: M, auth: Auth, params: Params): Promise<SlackAnswer<M>> {
    const body = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) body.set(key, String(value))
    }
    const authorization =
      auth.kind === "bearer"
        ? `Bearer ${auth.token}`
        : `Basic ${Buffer.from(`${auth.clientId}:${auth.clientSecret}`).toString("base64")}`
    const response = await fetch(`${this.baseUrl}/api/${method}`, {
      method: "POST",
      headers: { authorization, "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (response.status === 429) {
      const header = response.headers.get("retry-after")
      const seconds = header === null || header.trim() === "" ? Number.NaN : Number(header)
      if (Number.isFinite(seconds) && seconds >= 0) throw new SlackRateLimitedError(method, seconds * 1000)
      logger.warn({ method, retryAfterMs: MISSING_RETRY_AFTER_MS }, "Slack 429 without a usable Retry-After")
      throw new SlackRateLimitedError(method, MISSING_RETRY_AFTER_MS)
    }
    if (!response.ok) throw new SlackHttpError(method, response.status)

    const json = (await responseJsonOrNull(response)) as { ok?: unknown; error?: unknown } | null
    if (json?.ok === false) throw new SlackApiError(method, typeof json.error === "string" ? json.error : "unknown")
    const parsed = slackResponseSchemas[method].safeParse(json)
    if (!parsed.success) {
      logger.error(
        { method, issues: parsed.error.issues.map((issue) => issue.path.join(".")) },
        "Unexpected Slack body"
      )
      throw new SlackHttpError(method, response.status)
    }
    return { body: parsed.data as SlackResponse<M>, scopes: response.headers.get("x-oauth-scopes") }
  }
}
