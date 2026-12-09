import { ThreaApiError } from "./client"

const FETCH_TIMEOUT_MS = 30_000
const CALLBACK_TOKEN_HEADER = "X-Threa-Callback-Token"

/** Wire shape of a delegation on the public API (list + lifecycle responses). */
export interface DelegationSummary {
  id: string
  streamId: string
  title: string
  status: string
  claimedByLabel?: string
  statusNote?: string
  resultMessageId?: string
  sourceConversationId?: string
  createdAt: string
  statusChangedAt: string
}

/** Inspect response: the full working set without claim credentials. */
export interface InspectedDelegation extends DelegationSummary {
  brief: string
  contextRefs: string[]
  claimExpiresAt?: string
}

export interface ClaimedDelegation extends InspectedDelegation {
  /** Cleartext, returned exactly once — send it back as X-Threa-Callback-Token. */
  claimToken: string
  claimExpiresAt: string
}

export interface DelegationClientOptions {
  baseUrl: string
  workspaceId: string
  apiKey: string
  fetchTimeoutMs?: number
}

/**
 * Delegation lifecycle client, deliberately separate from `ThreaClient`: it accepts
 * either key kind and authenticates transitions with the `X-Threa-Callback-Token` header.
 */
export class DelegationClient {
  constructor(private readonly opts: DelegationClientOptions) {}

  private get base(): string {
    return this.opts.baseUrl.replace(/\/$/, "")
  }

  private path(suffix: string): string {
    return `${this.base}/api/v1/workspaces/${this.opts.workspaceId}/delegations${suffix}`
  }

  private async request<T>(url: string, init?: RequestInit & { claimToken?: string }): Promise<T> {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.opts.fetchTimeoutMs ?? FETCH_TIMEOUT_MS)
    try {
      return await this.requestWithin<T>(url, init, controller.signal)
    } finally {
      clearTimeout(timeout)
    }
  }

  private async requestWithin<T>(
    url: string,
    init: (RequestInit & { claimToken?: string }) | undefined,
    signal: AbortSignal
  ): Promise<T> {
    const { claimToken, ...request } = init ?? {}
    const response = await fetch(url, {
      ...request,
      signal,
      headers: {
        Authorization: `Bearer ${this.opts.apiKey}`,
        "Content-Type": "application/json",
        ...(claimToken ? { [CALLBACK_TOKEN_HEADER]: claimToken } : {}),
        ...request.headers,
      },
    })
    if (!response.ok) {
      let code: string | undefined
      if (response.headers.get("content-type")?.includes("application/json")) {
        try {
          const parsed = JSON.parse((await response.text()).slice(0, 2000)) as { code?: unknown }
          if (typeof parsed.code === "string") code = parsed.code
        } catch {
          code = undefined
        }
      }
      throw new ThreaApiError(`Threa API ${response.status}: ${response.statusText}`, response.status, code)
    }
    const { data } = (await response.json()) as { data: T }
    return data
  }

  /** Does not claim; the response never contains claim credentials. */
  async get(id: string): Promise<InspectedDelegation> {
    return this.request(this.path(`/${encodeURIComponent(id)}`))
  }

  /** Open delegations the key can access, oldest first. `since` narrows to a delta. */
  async listOpen(opts?: { since?: string }): Promise<DelegationSummary[]> {
    const query = opts?.since ? `?since=${encodeURIComponent(opts.since)}` : ""
    return this.request<DelegationSummary[]>(this.path(query))
  }

  /**
   * Persist `idempotencyKey` BEFORE calling: a retry bearing the live claim's key
   * re-keys it (fresh token and lease) instead of 409ing.
   * @throws `ThreaApiError` 409 (`DELEGATION_NOT_OPEN`) when another claimant won.
   */
  async claim(id: string, body: { claimedByLabel: string; idempotencyKey?: string }): Promise<ClaimedDelegation> {
    return this.request<ClaimedDelegation>(this.path(`/${id}/claim`), {
      method: "POST",
      body: JSON.stringify(body),
    })
  }

  async release(id: string, claimToken: string): Promise<DelegationSummary> {
    return this.request(this.path(`/${encodeURIComponent(id)}/release`), {
      method: "POST",
      body: "{}",
      claimToken,
    })
  }

  /** Renew the 15-minute lease. Liveness only — nothing changes on the card. */
  async heartbeat(id: string, claimToken: string): Promise<{ claimExpiresAt: string }> {
    return this.request(this.path(`/${id}/heartbeat`), { method: "POST", body: "{}", claimToken })
  }

  /** Progress note on the card (`claimed|running → running`); also renews the lease. */
  async reportStatus(id: string, claimToken: string, statusNote: string): Promise<DelegationSummary> {
    return this.request(this.path(`/${id}/status`), {
      method: "POST",
      body: JSON.stringify({ statusNote }),
      claimToken,
    })
  }

  /**
   * `resultMarkdown` posts into the card's thread as the key's identity, atomically with
   * the flip; same-token retries return the committed outcome without double-posting.
   */
  async complete(
    id: string,
    claimToken: string,
    body: { resultMarkdown?: string; metadata?: Record<string, string> }
  ): Promise<DelegationSummary & { resultMessageId?: string; resultThreadId?: string }> {
    return this.request(this.path(`/${id}/complete`), {
      method: "POST",
      body: JSON.stringify(body),
      claimToken,
    })
  }

  /** Terminal failure: the reason lands on the card. Idempotent like complete. */
  async fail(id: string, claimToken: string, errorMessage: string): Promise<DelegationSummary> {
    return this.request(this.path(`/${id}/fail`), {
      method: "POST",
      body: JSON.stringify({ errorMessage }),
      claimToken,
    })
  }

  /**
   * Files a card asking a stream member to grant this bot the delegation's stream, for
   * a claim that 404'd without a channel grant. Idempotent per (bot, stream); returns
   * `{ status: "already_granted" }` without `requestId` when access already exists.
   */
  async requestAccess(
    delegationId: string,
    opts?: { requestedByLabel?: string }
  ): Promise<{ requestId?: string; status: string }> {
    return this.request(this.path(`/${delegationId}/request-access`), {
      method: "POST",
      body: JSON.stringify(opts?.requestedByLabel ? { requestedByLabel: opts.requestedByLabel } : {}),
    })
  }
}
