import { createHash, randomBytes } from "node:crypto"
import type { Pool, PoolClient } from "pg"
import { HttpError, OutboxRepository, logger, streamConnectionId, withTransaction } from "@threahq/backend-common"
import {
  StreamConnectionErrorCodes,
  StreamConnectionStates,
  type StreamConnectionChannel,
  type StreamConnectionLookupResponse,
  type StreamConnectionSnapshot,
  type StreamConnectionState,
  type Visibility,
} from "@threahq/types"
import { StreamConnectionRepository } from "./repository"
import { WorkspaceRegistryRepository } from "../workspaces"
import { RegionUnavailableError, type RegionalClient } from "../../lib/regional-client"

export const OUTBOX_STREAM_CONNECTION_SYNC = "stream_connection_sync"

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const MAX_PENDING_INVITES = 25

export interface StreamConnectionSyncPayload extends Record<string, unknown> {
  connectionId: string
}

export interface CreateInviteParams {
  hostWorkspaceId: string
  hostStreamId: string
  invitedBy: string
}

export interface CreateInviteResult {
  snapshot: StreamConnectionSnapshot
  token: string
}

export interface AcceptParams {
  token: string
  partnerWorkspaceId: string
  visibility: Visibility
  acceptedBy: string
}

interface Dependencies {
  pool: Pool
  regionalClient: RegionalClient
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

function notFound(): HttpError {
  return new HttpError("Connection not found", { status: 404, code: StreamConnectionErrorCodes.NOT_FOUND })
}

function revoked(): HttpError {
  return new HttpError("Invite revoked", { status: 409, code: StreamConnectionErrorCodes.REVOKED })
}

function expired(): HttpError {
  return new HttpError("Invite expired", { status: 409, code: StreamConnectionErrorCodes.EXPIRED })
}

function alreadyConnected(): HttpError {
  return new HttpError("Workspace is already in this channel", {
    status: 409,
    code: StreamConnectionErrorCodes.ALREADY_CONNECTED,
  })
}

function notShareable(): HttpError {
  return new HttpError("Channel can no longer be shared", {
    status: 409,
    code: StreamConnectionErrorCodes.NOT_SHAREABLE,
  })
}

function alreadyAccepted(): HttpError {
  return new HttpError("Invite already accepted", { status: 409, code: StreamConnectionErrorCodes.ALREADY_ACCEPTED })
}

function tooManyInvites(): HttpError {
  return new HttpError("This channel has too many open invite links", {
    status: 409,
    code: StreamConnectionErrorCodes.TOO_MANY_INVITES,
  })
}

function hostRegionUnavailable(): HttpError {
  return new HttpError("The channel's region didn't answer", {
    status: 503,
    code: StreamConnectionErrorCodes.HOST_REGION_UNAVAILABLE,
  })
}

function refusalFor(
  invite: { state: StreamConnectionState; expiresAt: Date; hostWorkspaceId: string; partnerWorkspaceId: string | null },
  partnerWorkspaceId: string
): HttpError | null {
  if (invite.state === StreamConnectionStates.ACTIVE) {
    return invite.partnerWorkspaceId === partnerWorkspaceId ? null : alreadyAccepted()
  }
  if (invite.state === StreamConnectionStates.REVOKED) return revoked()
  if (invite.expiresAt <= new Date()) return expired()
  if (invite.hostWorkspaceId === partnerWorkspaceId) return alreadyConnected()
  return null
}

function lookupBase(snapshot: StreamConnectionSnapshot, channel: StreamConnectionChannel) {
  return {
    hostWorkspaceId: snapshot.hostWorkspaceId,
    hostWorkspaceName: snapshot.hostWorkspaceName,
    hostWorkspaceIconKey: snapshot.hostWorkspaceIconKey,
    hostRegion: snapshot.hostRegion,
    streamDisplayName: channel.displayName,
    streamSlug: channel.slug,
  }
}

async function enqueueSync(client: PoolClient, connectionIds: string[]): Promise<void> {
  await OutboxRepository.insertMany(
    client,
    connectionIds.map((connectionId) => ({
      eventType: OUTBOX_STREAM_CONNECTION_SYNC,
      payload: { connectionId } satisfies StreamConnectionSyncPayload,
    }))
  )
}

export async function resyncWorkspaceConnections(client: PoolClient, workspaceId: string): Promise<void> {
  const ids = await StreamConnectionRepository.bumpActiveRevisionsForWorkspace(client, workspaceId)
  await enqueueSync(client, ids)
}

export class StreamConnectionService {
  private pool: Pool
  private regionalClient: RegionalClient

  constructor({ pool, regionalClient }: Dependencies) {
    this.pool = pool
    this.regionalClient = regionalClient
  }

  async createInvite(params: CreateInviteParams): Promise<CreateInviteResult> {
    const host = await WorkspaceRegistryRepository.findById(this.pool, params.hostWorkspaceId)
    if (!host) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }

    const id = streamConnectionId()
    const token = randomBytes(32).toString("base64url")
    await withTransaction(this.pool, async (client) => {
      await StreamConnectionRepository.lockChannel(client, params.hostWorkspaceId, params.hostStreamId)
      const pending = await StreamConnectionRepository.countPendingInvites(
        client,
        params.hostWorkspaceId,
        params.hostStreamId
      )
      if (pending >= MAX_PENDING_INVITES) throw tooManyInvites()
      await StreamConnectionRepository.insert(client, {
        id,
        hostWorkspaceId: params.hostWorkspaceId,
        hostStreamId: params.hostStreamId,
        invitedBy: params.invitedBy,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      })
      await enqueueSync(client, [id])
    })
    return { snapshot: await this.requireSnapshot(id), token }
  }

  async revokeInvite(params: { connectionId: string; hostWorkspaceId: string }): Promise<StreamConnectionSnapshot> {
    await withTransaction(this.pool, async (client) => {
      const record = await StreamConnectionRepository.lockById(client, params.connectionId)
      if (!record || record.hostWorkspaceId !== params.hostWorkspaceId) throw notFound()
      if (record.state === StreamConnectionStates.ACTIVE) throw alreadyAccepted()
      if (record.state === StreamConnectionStates.INVITED) {
        await StreamConnectionRepository.revoke(client, record.id)
        await enqueueSync(client, [record.id])
      }
    })
    return this.requireSnapshot(params.connectionId)
  }

  async disconnect(params: { connectionId: string; workspaceId: string }): Promise<StreamConnectionSnapshot> {
    const found = await StreamConnectionRepository.findSnapshot(this.pool, params.connectionId)
    const side =
      found && (found.hostWorkspaceId === params.workspaceId || found.partnerWorkspaceId === params.workspaceId)
    if (!found || !side || found.state === StreamConnectionStates.INVITED) throw notFound()

    await withTransaction(this.pool, async (client) => {
      await StreamConnectionRepository.lockChannel(client, found.hostWorkspaceId, found.hostStreamId)
      const record = await StreamConnectionRepository.lockById(client, found.id)
      if (record?.state !== StreamConnectionStates.ACTIVE) return
      await StreamConnectionRepository.revoke(client, record.id)
      const partners = await StreamConnectionRepository.listPartners(
        client,
        record.hostWorkspaceId,
        record.hostStreamId
      )
      const partnerConnectionIds = partners.map((p) => p.connectionId)
      await StreamConnectionRepository.bumpRevisions(client, partnerConnectionIds)
      await enqueueSync(client, [record.id, ...partnerConnectionIds])
    })
    return this.requireSnapshot(params.connectionId)
  }

  async accept(params: AcceptParams): Promise<StreamConnectionSnapshot> {
    const partner = await WorkspaceRegistryRepository.findById(this.pool, params.partnerWorkspaceId)
    if (!partner) {
      throw new HttpError("Workspace not found", { status: 404, code: "NOT_FOUND" })
    }

    const tokenHash = hashToken(params.token)
    const found = await StreamConnectionRepository.findSnapshotByTokenHash(this.pool, tokenHash)
    if (!found) throw notFound()
    const early = refusalFor({ ...found, expiresAt: new Date(found.expiresAt) }, params.partnerWorkspaceId)
    if (early) throw early
    if (found.state === StreamConnectionStates.INVITED && !(await this.describeChannel(found)).shareable) {
      throw notShareable()
    }

    const connectionId = await withTransaction(this.pool, async (client) => {
      await StreamConnectionRepository.lockChannel(client, found.hostWorkspaceId, found.hostStreamId)
      const record = await StreamConnectionRepository.lockByTokenHash(client, tokenHash)
      if (!record) throw notFound()
      const refusal = refusalFor(record, params.partnerWorkspaceId)
      if (refusal) throw refusal
      if (record.state === StreamConnectionStates.ACTIVE) return record.id
      const partners = await StreamConnectionRepository.listPartners(
        client,
        record.hostWorkspaceId,
        record.hostStreamId
      )
      if (partners.some((p) => p.workspaceId === params.partnerWorkspaceId)) throw alreadyConnected()

      await StreamConnectionRepository.activate(client, {
        id: record.id,
        partnerWorkspaceId: params.partnerWorkspaceId,
        partnerVisibility: params.visibility,
        acceptedBy: params.acceptedBy,
      })
      const partnerConnectionIds = partners.map((p) => p.connectionId)
      await StreamConnectionRepository.bumpRevisions(client, partnerConnectionIds)
      await enqueueSync(client, [record.id, ...partnerConnectionIds])
      return record.id
    })
    return this.requireSnapshot(connectionId)
  }

  async listForWorkspace(params: {
    workspaceId: string
    streamId: string
    includeIds: string[]
  }): Promise<StreamConnectionSnapshot[]> {
    return StreamConnectionRepository.listSnapshotsForWorkspace(this.pool, params)
  }

  async lookup(token: string, workosUserId: string): Promise<StreamConnectionLookupResponse> {
    const snapshot = await StreamConnectionRepository.findSnapshotByTokenHash(this.pool, hashToken(token))
    if (!snapshot) throw notFound()
    if (snapshot.state === StreamConnectionStates.REVOKED) throw revoked()

    if (snapshot.state === StreamConnectionStates.INVITED) {
      if (new Date(snapshot.expiresAt) <= new Date()) throw expired()
      const channel = await this.describeChannel(snapshot)
      if (!channel.shareable) throw notShareable()
      const partners = await StreamConnectionRepository.listPartners(
        this.pool,
        snapshot.hostWorkspaceId,
        snapshot.hostStreamId
      )
      return {
        ...lookupBase(snapshot, channel),
        state: snapshot.state,
        partnerWorkspaceId: null,
        partnerWorkspaceName: null,
        partnerWorkspaceIconKey: null,
        partners: partners.map(({ workspaceId, workspaceName, workspaceIconKey }) => ({
          workspaceId,
          workspaceName,
          workspaceIconKey,
        })),
      }
    }

    const { partnerWorkspaceId, partnerWorkspaceName } = snapshot
    if (
      partnerWorkspaceId === null ||
      partnerWorkspaceName === null ||
      !(await WorkspaceRegistryRepository.isMember(this.pool, partnerWorkspaceId, workosUserId))
    ) {
      throw alreadyAccepted()
    }
    return {
      ...lookupBase(snapshot, await this.describeChannel(snapshot)),
      state: snapshot.state,
      partnerWorkspaceId,
      partnerWorkspaceName,
      partnerWorkspaceIconKey: snapshot.partnerWorkspaceIconKey,
    }
  }

  async syncToRegions(payload: StreamConnectionSyncPayload): Promise<void> {
    const snapshot = await StreamConnectionRepository.findSnapshot(this.pool, payload.connectionId)
    if (!snapshot) {
      logger.warn({ connectionId: payload.connectionId }, "Stream connection sync skipped: connection or host gone")
      return
    }
    const peers = await WorkspaceRegistryRepository.findByIds(this.pool, snapshot.peerWorkspaceIds)
    const regions = [
      ...new Set([snapshot.hostRegion, snapshot.partnerRegion, ...peers.map((peer) => peer.region)]),
    ].filter((region) => region !== null)
    const results = await Promise.allSettled(
      regions.map((region) => this.regionalClient.syncStreamConnection(region, snapshot))
    )
    const failures = results.flatMap((result, i) =>
      result.status === "rejected" ? [{ region: regions[i], reason: result.reason as unknown }] : []
    )
    if (failures.length > 0) {
      const detail = failures
        .map(({ region, reason }) => `${region}: ${reason instanceof Error ? reason.message : String(reason)}`)
        .join("; ")
      throw new AggregateError(
        failures.map((f) => f.reason),
        `Stream connection sync failed (${detail})`
      )
    }
  }

  private async describeChannel(snapshot: StreamConnectionSnapshot): Promise<StreamConnectionChannel> {
    try {
      return await this.regionalClient.describeStreamConnectionChannel(snapshot.hostRegion, {
        workspaceId: snapshot.hostWorkspaceId,
        streamId: snapshot.hostStreamId,
        invitedBy: snapshot.invitedBy,
      })
    } catch (err) {
      if (!(err instanceof RegionUnavailableError)) throw err
      logger.warn(
        { err, connectionId: snapshot.id, region: snapshot.hostRegion },
        "Stream connection channel lookup failed"
      )
      throw hostRegionUnavailable()
    }
  }

  private async requireSnapshot(id: string): Promise<StreamConnectionSnapshot> {
    const snapshot = await StreamConnectionRepository.findSnapshot(this.pool, id)
    if (!snapshot) throw notFound()
    return snapshot
  }
}
