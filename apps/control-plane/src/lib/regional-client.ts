import {
  logger,
  INTERNAL_API_KEY_HEADER,
  type WorkosMembershipStatus,
  responseTextOrEmpty,
} from "@threahq/backend-common"
import {
  streamConnectionChannelSchema,
  type FeatureFlagScope,
  type InternalAcceptInvitationResponse,
  type OrgWorkspaceClaimRequest,
  type OrgWorkspaceEnsureRequest,
  type StreamConnectionChannel,
  type StreamConnectionSnapshot,
  type WorkspaceTier,
} from "@threahq/types"
import type { RegionConfig } from "../config"

const REGIONAL_REQUEST_TIMEOUT_MS = 15_000
const CHANNEL_LOOKUP_TIMEOUT_MS = 5_000

export class RegionalClient {
  constructor(
    private regions: Record<string, RegionConfig>,
    private internalApiKey: string
  ) {}

  private getRegionUrl(region: string): string {
    const config = this.regions[region]
    if (!config) {
      throw new Error(`Unknown region: ${region}`)
    }
    return config.internalUrl
  }

  async createWorkspace(
    region: string,
    data: {
      id: string
      name: string
      slug: string
      ownerWorkosUserId: string
      ownerEmail: string
      ownerName: string
      timezone?: string
    }
  ): Promise<{ workspace: unknown }> {
    const url = `${this.getRegionUrl(region)}/internal/workspaces`
    let res: Response
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
        },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(REGIONAL_REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      logger.error({ err, region, url }, "Regional workspace creation request failed")
      throw err
    }

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ region, status: res.status, body }, "Regional workspace creation failed")
      throw new Error(`Regional backend returned ${res.status}: ${body}`)
    }

    return res.json()
  }

  async acceptInvitation(
    region: string,
    invitationId: string,
    data: { workosUserId: string; email: string; emailVerified: boolean; name: string }
  ): Promise<InternalAcceptInvitationResponse> {
    const url = `${this.getRegionUrl(region)}/internal/invitations/${invitationId}/accept`
    let res: Response
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
        },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(REGIONAL_REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      logger.error({ err, region, url, invitationId }, "Regional invitation acceptance request failed")
      throw err
    }

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ region, invitationId, status: res.status, body }, "Regional invitation acceptance failed")
      throw new RegionalInvitationError(res.status, body)
    }

    return res.json()
  }

  async syncWorkspaceMembership(
    region: string,
    data: {
      workspaceId: string
      workosUserId: string
      roleSlugs: string[]
      status: WorkosMembershipStatus
      lastEventAt: Date
    }
  ): Promise<void> {
    await this.postInternal(
      region,
      "/internal/authz/memberships",
      {
        kind: "upsert",
        workspaceId: data.workspaceId,
        workosUserId: data.workosUserId,
        roleSlugs: data.roleSlugs,
        status: data.status,
        lastEventAt: data.lastEventAt.toISOString(),
      },
      "Regional authz membership sync"
    )
  }

  async removeWorkspaceMembership(
    region: string,
    data: { workspaceId: string; workosUserId: string; eventCreatedAt: Date }
  ): Promise<void> {
    await this.postInternal(
      region,
      "/internal/authz/memberships",
      {
        kind: "remove",
        workspaceId: data.workspaceId,
        workosUserId: data.workosUserId,
        eventCreatedAt: data.eventCreatedAt.toISOString(),
      },
      "Regional authz membership removal"
    )
  }

  private async postInternal(
    region: string,
    path: string,
    body: Record<string, unknown>,
    logContext: string
  ): Promise<void> {
    await this.requestInternal(region, path, { method: "POST", body: JSON.stringify(body) }, logContext)
  }

  private async requestInternal(
    region: string,
    path: string,
    init: { method: "GET" | "POST"; body?: string },
    logContext: string,
    timeoutMs = REGIONAL_REQUEST_TIMEOUT_MS
  ): Promise<Response> {
    const url = `${this.getRegionUrl(region)}${path}`
    let res: Response
    try {
      res = await fetch(url, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      logger.error({ err, region, url }, `${logContext} request failed`)
      throw new RegionUnavailableError(err instanceof Error ? err.message : String(err), { cause: err })
    }

    if (!res.ok) {
      const responseBody = await responseTextOrEmpty(res)
      logger.error({ region, status: res.status, body: responseBody }, `${logContext} failed`)
      const message = `Regional backend returned ${res.status}: ${responseBody}`
      throw res.status >= 500 ? new RegionUnavailableError(message) : new Error(message)
    }
    return res
  }

  async syncFeatureFlags(
    region: string,
    data: { workspaceId: string; subjectType: FeatureFlagScope; subjectId: string; overrides: Record<string, string> }
  ): Promise<void> {
    await this.postInternal(region, "/internal/feature-flags", data, "Regional feature flag sync")
  }

  async syncAISpendControls(
    region: string,
    data: { workspaceId: string; operatorCeilingUsd: number; operatorAiDisabled: boolean }
  ): Promise<void> {
    await this.postInternal(region, "/internal/ai-spend-controls", data, "Regional AI spend controls sync")
  }

  async syncWorkspaceTier(region: string, data: { workspaceId: string; tier: WorkspaceTier }): Promise<void> {
    await this.postInternal(region, "/internal/workspace-tier", data, "Regional workspace tier sync")
  }

  async ensureOrgWorkspace(region: string, data: OrgWorkspaceEnsureRequest): Promise<void> {
    await this.postInternal(region, "/internal/org-workspaces", data, "Regional org workspace ensure")
  }

  async claimOrgWorkspace(region: string, data: OrgWorkspaceClaimRequest): Promise<void> {
    await this.postInternal(region, "/internal/org-workspaces/claim", data, "Regional org workspace claim")
  }

  async syncStreamConnection(region: string, snapshot: StreamConnectionSnapshot): Promise<void> {
    await this.postInternal(region, "/internal/stream-connections", snapshot, "Regional stream connection sync")
  }

  async describeStreamConnectionChannel(
    region: string,
    params: { workspaceId: string; streamId: string; invitedBy: string }
  ): Promise<StreamConnectionChannel> {
    const query = new URLSearchParams(params)
    const res = await this.requestInternal(
      region,
      `/internal/stream-connections/channel?${query}`,
      { method: "GET" },
      "Regional stream connection channel lookup",
      CHANNEL_LOOKUP_TIMEOUT_MS
    )
    return streamConnectionChannelSchema.parse(await res.json())
  }

  async syncPlatformAdminAccess(
    region: string,
    data: { workspaceId: string; workosUserId: string; isPlatformAdmin: boolean }
  ): Promise<void> {
    await this.postInternal(region, "/internal/platform-admin", data, "Regional platform-admin sync")
  }

  async dispatchGithubWebhook(
    region: string,
    data: {
      deliveryGuid: string
      eventType: string
      action: string | null
      installationId: string | null
      repositoryFullName: string | null
      payload: Record<string, unknown>
    }
  ): Promise<void> {
    await this.postInternal(region, "/internal/github/webhook-events", data, "GitHub webhook dispatch")
  }

  async claimInvitationLink(
    region: string,
    data: { token: string; email: string }
  ): Promise<{ ok: true; alreadyMember?: { workspaceId: string } }> {
    const url = `${this.getRegionUrl(region)}/internal/invitations/claim-link`
    let res: Response
    try {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
        },
        body: JSON.stringify(data),
        signal: AbortSignal.timeout(REGIONAL_REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      logger.error({ err, region, url }, "Regional invitation link claim request failed")
      throw err
    }

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ region, status: res.status, body }, "Regional invitation link claim failed")
      throw new RegionalInvitationError(res.status, body)
    }

    return res.json()
  }
}

export class RegionUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = "RegionUnavailableError"
  }
}

export class RegionalInvitationError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string
  ) {
    super(`Regional backend returned ${status}: ${body}`)
    this.name = "RegionalInvitationError"
  }

  upstreamCode(): string | null {
    try {
      const parsed = JSON.parse(this.body) as { code?: string }
      return typeof parsed.code === "string" ? parsed.code : null
    } catch {
      return null
    }
  }
}
