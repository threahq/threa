import { logger } from "./logger"
import { HttpError, INTERNAL_API_KEY_HEADER, responseTextOrEmpty } from "@threahq/backend-common"
import {
  StreamConnectionErrorCodes,
  streamConnectionSnapshotSchema,
  type InvitationStatus,
  type StreamConnectionSnapshot,
  type Visibility,
  type WorkspaceInvitableRole,
  type WorkspaceRoleSlug,
} from "@threahq/types"
import { z } from "zod"

const REQUEST_TIMEOUT_MS = 10_000

const createdInviteSchema = z.object({ snapshot: streamConnectionSnapshotSchema, token: z.string() })
const snapshotResponseSchema = z.object({ snapshot: streamConnectionSnapshotSchema })
const snapshotsResponseSchema = z.object({ snapshots: z.array(streamConnectionSnapshotSchema) })
const streamConnectionOutcomeCodes = new Set<string>(Object.values(StreamConnectionErrorCodes))

function toControlPlaneHttpError(status: number, bodyText: string, fallbackMessage: string): HttpError {
  let message = fallbackMessage
  let code: string | undefined
  if (bodyText) {
    try {
      const parsed = JSON.parse(bodyText) as { error?: unknown; code?: unknown }
      if (typeof parsed.error === "string" && parsed.error.length > 0) message = parsed.error
      if (typeof parsed.code === "string" && parsed.code.length > 0) code = parsed.code
    } catch {}
  }
  // @ts-expect-error INV-32 deferred: a code-less control-plane reply keeps its code-less body until a fallback code ships
  return new HttpError(message, { status, code })
}

export class ControlPlaneClient {
  constructor(
    private baseUrl: string,
    private internalApiKey: string
  ) {}

  async createInvitationShadow(params: {
    id: string
    workspaceId: string
    region: string
    expiresAt: Date | null
    maxUses?: number | null
    useCount?: number
    revision?: number
    status?: InvitationStatus
    kind: "email" | "link"
    email: string | null
    tokenHash: string | null
    roleSlug: WorkspaceInvitableRole
    inviterWorkosUserId?: string
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/invitation-shadows`
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({
        ...params,
        expiresAt: params.expiresAt?.toISOString() ?? null,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ status: res.status, body }, "Failed to create invitation shadow")
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async notifyInvitationLinkClaimed(params: {
    parentInvitationId: string
    childInvitationId?: string
    email: string
    expiresAt?: Date | null
    maxUses?: number | null
    useCount?: number
    revision?: number
    inviterWorkosUserId?: string
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/invitation-shadows/${params.parentInvitationId}/claim`
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({
        ...(params.childInvitationId ? { childInvitationId: params.childInvitationId } : {}),
        email: params.email,
        ...(params.expiresAt !== undefined ? { expiresAt: params.expiresAt?.toISOString() ?? null } : {}),
        ...(params.maxUses !== undefined ? { maxUses: params.maxUses } : {}),
        ...(params.useCount !== undefined ? { useCount: params.useCount } : {}),
        ...(params.revision !== undefined ? { revision: params.revision } : {}),
        ...(params.inviterWorkosUserId ? { inviterWorkosUserId: params.inviterWorkosUserId } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error(
        {
          parentInvitationId: params.parentInvitationId,
          childInvitationId: params.childInvitationId,
          status: res.status,
          body,
        },
        "Failed to notify invitation link claim"
      )
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async getWorkspaceMembership(params: { workspaceId: string; workosUserId: string }): Promise<{ member: boolean }> {
    const url = `${this.baseUrl}/internal/workspaces/${encodeURIComponent(params.workspaceId)}/members/${encodeURIComponent(params.workosUserId)}`
    const res = await fetch(url, {
      method: "GET",
      headers: {
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ status: res.status }, "Failed to confirm workspace membership with control plane")
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }

    const data = (await res.json()) as { member?: unknown }
    return { member: data.member === true }
  }

  async changeWorkspaceMemberRole(params: {
    workspaceId: string
    targetUserId: string
    actorWorkosUserId: string
    roleSlug: WorkspaceRoleSlug
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/workspaces/${params.workspaceId}/members/${params.targetUserId}/role`
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({
        actor: { workosUserId: params.actorWorkosUserId },
        roleSlug: params.roleSlug,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error(
        { workspaceId: params.workspaceId, targetUserId: params.targetUserId, status: res.status, body },
        "Failed to change workspace member role"
      )
      throw toControlPlaneHttpError(res.status, body, "Failed to change workspace member role")
    }
  }

  async removeWorkspaceMember(params: {
    workspaceId: string
    targetUserId: string
    actorWorkosUserId: string
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/workspaces/${params.workspaceId}/members/${params.targetUserId}`
    const res = await fetch(url, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({
        actor: { workosUserId: params.actorWorkosUserId },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error(
        { workspaceId: params.workspaceId, targetUserId: params.targetUserId, status: res.status, body },
        "Failed to remove workspace member"
      )
      throw toControlPlaneHttpError(res.status, body, "Failed to remove workspace member")
    }
  }

  async syncWorkspaceIdentity(workspaceId: string, identity: { name: string; iconKey: string | null }): Promise<void> {
    const url = `${this.baseUrl}/internal/workspaces/${encodeURIComponent(workspaceId)}/identity`
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify(identity),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ workspaceId, status: res.status, body }, "Failed to sync workspace identity")
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async registerIntegrationRoute(params: {
    provider: string
    externalId: string
    region: string
    workspaceId: string
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/integration-routes`
    const res = await fetch(url, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error(
        { provider: params.provider, externalId: params.externalId, status: res.status, body },
        "Failed to register integration route"
      )
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async unregisterIntegrationRoute(params: {
    provider: string
    externalId: string
    workspaceId: string
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/integration-routes`
    const res = await fetch(url, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error(
        { provider: params.provider, externalId: params.externalId, status: res.status, body },
        "Failed to unregister integration route"
      )
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async acknowledgeInvitationAccepted(params: {
    invitationId: string
    workspaceId: string
    email: string
    workosUserId: string
    needsWorkosMembership: boolean
    parentInvitationId?: string
    expiresAt?: Date | null
    maxUses?: number | null
    useCount?: number
    revision?: number
    status?: InvitationStatus
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/invitation-shadows/${params.invitationId}/accepted`
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({
        workspaceId: params.workspaceId,
        email: params.email,
        workosUserId: params.workosUserId,
        needsWorkosMembership: params.needsWorkosMembership,
        ...(params.parentInvitationId ? { parentInvitationId: params.parentInvitationId } : {}),
        ...(params.expiresAt !== undefined ? { expiresAt: params.expiresAt?.toISOString() ?? null } : {}),
        ...(params.maxUses !== undefined ? { maxUses: params.maxUses } : {}),
        ...(params.useCount !== undefined ? { useCount: params.useCount } : {}),
        ...(params.revision !== undefined ? { revision: params.revision } : {}),
        ...(params.status !== undefined ? { status: params.status } : {}),
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error(
        { invitationId: params.invitationId, status: res.status, body },
        "Failed to acknowledge invitation acceptance"
      )
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async updateInvitationLinkShadow(params: {
    id: string
    expiresAt: Date | null
    maxUses: number | null
    useCount: number
    revision: number
    status: InvitationStatus
  }): Promise<void> {
    const url = `${this.baseUrl}/internal/invitation-shadows/${params.id}`
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({
        expiresAt: params.expiresAt?.toISOString() ?? null,
        maxUses: params.maxUses,
        useCount: params.useCount,
        revision: params.revision,
        status: params.status,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ id: params.id, status: res.status, body }, "Failed to update invitation link shadow")
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async revokeInvitationShadow(id: string): Promise<void> {
    const url = `${this.baseUrl}/internal/invitation-shadows/${id}`
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
      },
      body: JSON.stringify({ status: "revoked" }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      logger.error({ id, status: res.status, body }, "Failed to revoke invitation shadow")
      throw new Error(`Control-plane returned ${res.status}: ${body}`)
    }
  }

  async createStreamConnectionInvite(params: {
    hostWorkspaceId: string
    hostStreamId: string
    invitedBy: string
  }): Promise<z.infer<typeof createdInviteSchema>> {
    const body = await this.postStreamConnection("/internal/stream-connections", params, "create share link")
    return createdInviteSchema.parse(body)
  }

  async revokeStreamConnectionInvite(params: {
    connectionId: string
    hostWorkspaceId: string
  }): Promise<StreamConnectionSnapshot> {
    const body = await this.postStreamConnection(
      `/internal/stream-connections/${encodeURIComponent(params.connectionId)}/revoke`,
      { hostWorkspaceId: params.hostWorkspaceId },
      "revoke share link"
    )
    return snapshotResponseSchema.parse(body).snapshot
  }

  async disconnectStreamConnection(params: {
    connectionId: string
    workspaceId: string
  }): Promise<StreamConnectionSnapshot> {
    const body = await this.postStreamConnection(
      `/internal/stream-connections/${encodeURIComponent(params.connectionId)}/disconnect`,
      { workspaceId: params.workspaceId },
      "disconnect shared channel"
    )
    return snapshotResponseSchema.parse(body).snapshot
  }

  async acceptStreamConnection(params: {
    token: string
    partnerWorkspaceId: string
    visibility: Visibility
    acceptedBy: string
  }): Promise<StreamConnectionSnapshot> {
    const body = await this.postStreamConnection("/internal/stream-connections/accept", params, "accept share link")
    return snapshotResponseSchema.parse(body).snapshot
  }

  async listStreamConnections(params: {
    workspaceId: string
    streamId: string
    includeIds: string[]
  }): Promise<StreamConnectionSnapshot[]> {
    const body = await this.postStreamConnection("/internal/stream-connections/list", params, "read shared channel")
    return snapshotsResponseSchema.parse(body).snapshots
  }

  private async postStreamConnection(path: string, payload: unknown, action: string): Promise<unknown> {
    let res: Response
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method: "POST",
        body: JSON.stringify(payload),
        headers: {
          "Content-Type": "application/json",
          [INTERNAL_API_KEY_HEADER]: this.internalApiKey,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      logger.error({ err, path }, `Failed to ${action}`)
      throw new HttpError(`Failed to ${action}`, { status: 502, code: "CONTROL_PLANE_UNAVAILABLE" })
    }
    if (!res.ok) {
      const body = await responseTextOrEmpty(res)
      const error = toControlPlaneHttpError(res.status, body, `Failed to ${action}`)
      if (error.code && streamConnectionOutcomeCodes.has(error.code)) {
        logger.info({ path, status: res.status, code: error.code }, `Failed to ${action}`)
        throw error
      }
      logger.error({ path, status: res.status, body }, `Failed to ${action}`)
      const code = res.status >= 500 ? "CONTROL_PLANE_UNAVAILABLE" : "CONTROL_PLANE_REJECTED"
      throw new HttpError(`Failed to ${action}`, { status: 502, code })
    }
    return res.json()
  }
}
