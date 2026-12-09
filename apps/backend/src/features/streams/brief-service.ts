import type { Pool, PoolClient } from "pg"
import { STREAM_BRIEF_MAX_CHARS, type BriefUpdatedEventPayload } from "@threahq/types"
import { streamBriefId, streamBriefRevisionId, eventId } from "../../lib/id"
import { withTransaction } from "../../db"
import { HttpError } from "../../lib/errors"
import { OutboxRepository } from "../../lib/outbox"
import { StreamEventRepository } from "./event-repository"
import { StreamRepository } from "./repository"
import { assertPrincipalMayManageChannel, assertStreamWritable, type StreamWritePrincipal } from "./write-authority"
import { StreamBriefRepository, type BriefAuthorKind, type StreamBrief } from "./brief-repository"

export { STREAM_BRIEF_MAX_CHARS }

export function resolveBriefStreamId(stream: { id: string; rootStreamId: string | null }): string {
  return stream.rootStreamId ?? stream.id
}

export interface UpdateBriefParams {
  workspaceId: string
  streamId: string
  content: string
  expectedVersion: number
  updatedByKind: BriefAuthorKind
  updatedById: string
  reason?: string
  principal: StreamWritePrincipal
  requestedStreamId: string
}

export type UpdateBriefResult =
  | { outcome: "updated"; brief: StreamBrief }
  | { outcome: "version_conflict"; current: StreamBrief | null }

export class StreamBriefService {
  private pool: Pool

  constructor(deps: { pool: Pool }) {
    this.pool = deps.pool
  }

  async get(params: { workspaceId: string; streamId: string }): Promise<StreamBrief | null> {
    return StreamBriefRepository.findByStreamId(this.pool, params.workspaceId, params.streamId)
  }

  async update(params: UpdateBriefParams): Promise<UpdateBriefResult> {
    return this.updateInTransaction(params, true)
  }

  async updateGenerated(params: UpdateBriefParams): Promise<UpdateBriefResult> {
    return this.updateInTransaction(params, true)
  }

  async updateInternal(params: Omit<UpdateBriefParams, "principal" | "requestedStreamId">): Promise<UpdateBriefResult> {
    return this.updateInTransaction(params, false)
  }

  private async updateInTransaction(
    params: UpdateBriefParams | Omit<UpdateBriefParams, "principal" | "requestedStreamId">,
    enforceAuthority: boolean
  ): Promise<UpdateBriefResult> {
    const { workspaceId, streamId, content, expectedVersion, updatedByKind, updatedById, reason } = params

    return withTransaction(this.pool, async (client) => {
      if (enforceAuthority) {
        const request = params as UpdateBriefParams
        const authority = await assertStreamWritable(client, {
          workspaceId,
          streamId: request.requestedStreamId,
          principal: request.principal,
        })
        const effectiveRootId = authority.target.rootStreamId ?? authority.target.id
        if (effectiveRootId !== streamId) throw new HttpError("Stream not found", { status: 404, code: "NOT_FOUND" })
        await assertPrincipalMayManageChannel(client, workspaceId, authority.root, request.principal)
        const freshTarget = await StreamRepository.findById(client, request.workspaceId, request.requestedStreamId)
        if (freshTarget?.e2eEnabled) {
          throw new HttpError("Briefs are not supported on encrypted streams", {
            status: 400,
            code: "BRIEF_E2E_UNSUPPORTED",
          })
        }
      }
      if (content.length > STREAM_BRIEF_MAX_CHARS) {
        throw new HttpError(`Brief exceeds ${STREAM_BRIEF_MAX_CHARS} characters`, {
          status: 400,
          code: "BRIEF_TOO_LONG",
          details: { maxChars: STREAM_BRIEF_MAX_CHARS },
        })
      }
      const brief =
        expectedVersion === 0
          ? await StreamBriefRepository.insertFirstVersion(client, {
              id: streamBriefId(),
              workspaceId,
              streamId,
              content,
              updatedByKind,
              updatedById,
            })
          : await StreamBriefRepository.updateAtVersion(client, {
              workspaceId,
              streamId,
              content,
              expectedVersion,
              updatedByKind,
              updatedById,
            })

      if (!brief) {
        const current = await StreamBriefRepository.findByStreamId(client, workspaceId, streamId)
        return { outcome: "version_conflict", current }
      }

      await StreamBriefRepository.insertRevision(client, {
        id: streamBriefRevisionId(),
        workspaceId,
        briefId: brief.id,
        streamId,
        version: brief.version,
        content: brief.content,
        updatedByKind,
        updatedById,
      })

      await this.appendBriefUpdatedEvent(client, {
        workspaceId,
        streamId,
        payload: { briefId: brief.id, version: brief.version, reason: reason ?? null },
        actorId: updatedById,
        actorType: updatedByKind,
      })

      return { outcome: "updated", brief }
    })
  }

  private async appendBriefUpdatedEvent(
    client: PoolClient,
    params: {
      workspaceId: string
      streamId: string
      payload: BriefUpdatedEventPayload
      actorId: string
      actorType: BriefAuthorKind
    }
  ): Promise<void> {
    const event = await StreamEventRepository.insert(client, {
      id: eventId(),
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      eventType: "brief_updated",
      payload: params.payload,
      actorId: params.actorId,
      actorType: params.actorType,
    })
    await OutboxRepository.insert(client, "stream:brief_updated", {
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      event,
    })
  }
}
