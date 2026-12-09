import type { Pool, PoolClient } from "pg"
import type { Draft as DraftView, JSONContent, DraftCommand } from "@threahq/types"
import { withTransaction } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { draftId } from "../../lib/id"
import { DraftsRepository, type Draft } from "./repository"
import { toDraftView } from "./view"

interface DraftsServiceDeps {
  pool: Pool
}

export interface UpsertDraftParams {
  workspaceId: string
  userId: string
  id: string
  scope: string
  rootStreamId: string | null
  expectedVersion: number
  writeId: string
  priorWriteIds: string[]
  clientUpdatedAt: Date
  stashedAt: Date | null | undefined
  contentJson: JSONContent | null
  contentMarkdown: string | null
  attachmentIds: string[]
  command: DraftCommand | null
  contextRefs: Record<string, unknown>[] | null
  ciphertext: string | null
  envelope: unknown | null
  e2eVersion: number | null
}

export interface UpsertDraftResult {
  draft: DraftView
  split: boolean
  originalId?: string
  keptDraft?: DraftView
}

export interface ResolveDraftParams {
  workspaceId: string
  userId: string
  id: string
  expectedVersion: number
  supersededWriteIds?: string[]
}

export interface DeleteDraftParams {
  workspaceId: string
  userId: string
  id: string
  supersededWriteIds?: string[]
}

export class DraftsService {
  private readonly pool: Pool

  constructor(deps: DraftsServiceDeps) {
    this.pool = deps.pool
  }

  async upsert(params: UpsertDraftParams): Promise<UpsertDraftResult> {
    return withTransaction(this.pool, async (client) => {
      const ownWriteIds = [params.writeId, ...params.priorWriteIds]
      const insertParams = {
        workspaceId: params.workspaceId,
        userId: params.userId,
        scope: params.scope,
        rootStreamId: params.rootStreamId,
        contentJson: params.contentJson,
        contentMarkdown: params.contentMarkdown,
        attachmentIds: params.attachmentIds,
        command: params.command,
        contextRefs: params.contextRefs,
        ciphertext: params.ciphertext,
        envelope: params.envelope,
        e2eVersion: params.e2eVersion,
        clientUpdatedAt: params.clientUpdatedAt,
        stashedAt: params.stashedAt ?? null,
        lastClientWriteId: params.writeId,
      }

      const inserted = await DraftsRepository.insertIfAbsent(client, { id: params.id, ...insertParams })
      if (inserted) {
        return this.finishUpsert(client, inserted, false)
      }

      const existing = await DraftsRepository.findByIdForUpdate(client, params.workspaceId, params.userId, params.id)

      if (existing?.deletedAt) {
        const exactRetry = existing.lastClientWriteId !== null && existing.lastClientWriteId === params.writeId
        const superseded = new Set(existing.supersededWriteIds ?? [])
        if (exactRetry || ownWriteIds.some((id) => superseded.has(id))) {
          return { draft: toDraftView(existing), split: false }
        }
      } else if (existing) {
        if (existing.lastClientWriteId === params.writeId) {
          return { draft: toDraftView(existing), split: false }
        }
        const updated = await DraftsRepository.casUpdate(client, {
          workspaceId: params.workspaceId,
          userId: params.userId,
          id: params.id,
          expectedVersion: params.expectedVersion,
          ownWriteIds,
          scope: params.scope,
          rootStreamId: params.rootStreamId,
          contentJson: params.contentJson,
          contentMarkdown: params.contentMarkdown,
          attachmentIds: params.attachmentIds,
          command: params.command,
          contextRefs: params.contextRefs,
          ciphertext: params.ciphertext,
          envelope: params.envelope,
          e2eVersion: params.e2eVersion,
          clientUpdatedAt: params.clientUpdatedAt,
          stashedAt: params.stashedAt,
          lastClientWriteId: params.writeId,
        })
        if (updated) {
          return this.finishUpsert(client, updated, false)
        }
      }

      const newRow = await DraftsRepository.insertIfAbsent(client, { id: draftId(), ...insertParams })
      if (!newRow) {
        throw new Error("draft split insert returned no row (id collision)")
      }
      const result = await this.finishUpsert(client, newRow, true)
      const keptDraft = existing && !existing.deletedAt ? toDraftView(existing) : undefined
      return { ...result, originalId: params.id, ...(keptDraft ? { keptDraft } : {}) }
    })
  }

  async resolve(params: ResolveDraftParams): Promise<{ resolved: boolean }> {
    return withTransaction(this.pool, async (client) => {
      const supersededWriteIds = params.supersededWriteIds ?? []
      const deleted = await DraftsRepository.softDeleteCas(client, {
        workspaceId: params.workspaceId,
        userId: params.userId,
        id: params.id,
        expectedVersion: params.expectedVersion,
        supersededWriteIds,
      })
      if (!deleted) {
        await DraftsRepository.mergeTombstoneSupersededWriteIds(client, {
          workspaceId: params.workspaceId,
          userId: params.userId,
          id: params.id,
          supersededWriteIds,
        })
        return { resolved: false }
      }
      await this.publishDelete(client, params.workspaceId, params.userId, params.id)
      return { resolved: true }
    })
  }

  async delete(params: DeleteDraftParams): Promise<void> {
    return withTransaction(this.pool, async (client) => {
      const supersededWriteIds = params.supersededWriteIds ?? []
      const deleted = await DraftsRepository.softDelete(
        client,
        params.workspaceId,
        params.userId,
        params.id,
        supersededWriteIds
      )
      if (deleted) {
        await this.publishDelete(client, params.workspaceId, params.userId, params.id)
      } else {
        await DraftsRepository.mergeTombstoneSupersededWriteIds(client, {
          workspaceId: params.workspaceId,
          userId: params.userId,
          id: params.id,
          supersededWriteIds,
        })
      }
    })
  }

  async list(params: { workspaceId: string; userId: string }): Promise<DraftView[]> {
    const rows = await DraftsRepository.listByUser(this.pool, params.workspaceId, params.userId)
    return rows.map(toDraftView)
  }

  private async finishUpsert(client: PoolClient, row: Draft, split: boolean): Promise<UpsertDraftResult> {
    const view = toDraftView(row)
    await this.publishUpsert(client, view)
    return { draft: view, split }
  }

  private publishUpsert(client: PoolClient, view: DraftView): Promise<unknown> {
    return OutboxRepository.insert(client, "draft:upserted", {
      workspaceId: view.workspaceId,
      targetUserId: view.userId,
      draft: view,
    })
  }

  private publishDelete(
    client: PoolClient,
    workspaceId: string,
    userId: string,
    draftIdValue: string
  ): Promise<unknown> {
    return OutboxRepository.insert(client, "draft:deleted", {
      workspaceId,
      targetUserId: userId,
      draftId: draftIdValue,
    })
  }
}
