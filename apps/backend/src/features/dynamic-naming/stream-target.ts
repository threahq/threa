import type { Pool, PoolClient } from "pg"
import { StreamTypes, TitleSources, Visibilities } from "@threahq/types"
import { withClient } from "../../db"
import { MessageFormatter } from "@threahq/memory"
import { OutboxRepository } from "../../lib/outbox"
import { logger } from "../../lib/logger"
import { AttachmentRepository, awaitAttachmentProcessing, type AttachmentWithExtraction } from "../attachments"
import { E2eStreamsRepository } from "../e2e-streams"
import { awaitLinkPreviewProcessing, enrichMessagesWithLinkPreviewMap } from "../link-previews"
import { MessageRepository, MessageWindows, findAnchorOpening } from "../messaging"
import { findSharedTree, viewAsPartner } from "../stream-connections"
import { resolveEffectiveAccessStream, StreamRepository, type Stream } from "../streams"
import { DYNAMIC_NAMING_MAX_EXISTING_TITLES, DYNAMIC_NAMING_MAX_MESSAGES } from "./config"
import type {
  DynamicNamingTargetAdapter,
  DynamicNamingTargetContext,
  DynamicNamingTargetLockParams,
  DynamicNamingTargetSnapshot,
} from "./types"

export interface StreamBackedTargetSnapshot extends DynamicNamingTargetSnapshot {
  stream: Stream
}

function isStreamTargetSnapshot(target: DynamicNamingTargetSnapshot): target is StreamBackedTargetSnapshot {
  return target.targetKind === "stream" && "stream" in target
}

export class DynamicNamingStreamTarget implements DynamicNamingTargetAdapter {
  constructor(
    private readonly pool: Pool,
    private readonly messageFormatter: MessageFormatter
  ) {}

  async resolveAuthorityStreamId(_client: PoolClient, params: DynamicNamingTargetLockParams): Promise<string | null> {
    return params.targetKind === "stream" ? params.targetId : null
  }

  async lockAndValidate(
    client: PoolClient,
    params: DynamicNamingTargetLockParams
  ): Promise<StreamBackedTargetSnapshot | null> {
    if (params.targetKind !== "stream") return null
    const stream = await StreamRepository.findByIdForUpdateBlocking(client, params.workspaceId, params.targetId)
    if (!stream || stream.archivedAt) return null
    if (
      stream.type !== StreamTypes.SCRATCHPAD &&
      stream.type !== StreamTypes.THREAD &&
      stream.type !== StreamTypes.ASIDE
    )
      return null
    if (await E2eStreamsRepository.isE2eStream(client, params.workspaceId, params.targetId)) return null

    const source = stream.displayNameSource ?? (stream.displayName ? TitleSources.LEGACY : null)
    if (source !== null && source !== TitleSources.GENERATED) return null
    const titleRevision = stream.displayNameRevision ?? 0
    if (params.expectedTitleRevision !== undefined && params.expectedTitleRevision !== titleRevision) return null

    const stats = await MessageRepository.getNamingStats(client, params.workspaceId, stream.id)
    return {
      workspaceId: stream.workspaceId,
      targetKind: "stream",
      targetId: stream.id,
      messageCount: stats.count,
      latestMessageAt: stats.latestMessageAt,
      title: stream.displayName,
      titleSource: source,
      titleRevision,
      stream,
    }
  }

  async loadContext(target: DynamicNamingTargetSnapshot): Promise<DynamicNamingTargetContext | null> {
    const fetched = await withClient(this.pool, async (client) => {
      const stream = await StreamRepository.findById(client, target.workspaceId, target.targetId)
      if (!stream) return null
      if (await E2eStreamsRepository.isE2eStream(client, target.workspaceId, target.targetId)) return null
      const { opening, messages: replies } = await MessageWindows.latest(client, stream, DYNAMIC_NAMING_MAX_MESSAGES)
      const anchor = opening ?? (await findAnchorOpening(client, stream))
      const anchored = anchor ? [anchor, ...replies] : replies
      const sharedTree = await findSharedTree(client, target.workspaceId, stream.id)
      const messages = await viewAsPartner(client, target.workspaceId, sharedTree, anchored)
      const sameType = await StreamRepository.list(client, stream.workspaceId, { types: [stream.type] })
      const siblings = sameType.filter(
        (s) =>
          (stream.type !== StreamTypes.ASIDE || s.createdBy === stream.createdBy) &&
          (!sharedTree || sharedTree.streamIds.has(s.id))
      )
      const attachmentsByMessage = await AttachmentRepository.findByMessageIds(
        client,
        target.workspaceId,
        messages.map((message) => message.id)
      )
      const attachmentIds = [...attachmentsByMessage.values()].flatMap((attachments) =>
        attachments.map((attachment) => attachment.id)
      )
      return { stream, messages, siblings, attachmentIds, sharedRootStreamId: sharedTree?.rootStreamId ?? null }
    })
    if (!fetched || fetched.messages.length === 0) return null

    const linkPreviewProcessing = fetched.sharedRootStreamId
      ? null
      : awaitLinkPreviewProcessing(this.pool, target.workspaceId, fetched.messages)
    if (fetched.attachmentIds.length > 0) {
      const result = await awaitAttachmentProcessing(this.pool, target.workspaceId, fetched.attachmentIds)
      logger.debug(
        {
          targetId: target.targetId,
          completedCount: result.completedIds.length,
          failedCount: result.failedOrTimedOutIds.length,
        },
        "Dynamic naming attachment context ready"
      )
    }

    const [linkPreviews, attachmentsByMessageId] = await Promise.all([
      linkPreviewProcessing,
      fetched.attachmentIds.length > 0
        ? AttachmentRepository.findByMessageIdsWithExtractions(
            this.pool,
            target.workspaceId,
            fetched.messages.map((message) => message.id)
          )
        : Promise.resolve(new Map<string, AttachmentWithExtraction[]>()),
    ])
    const messages = linkPreviews
      ? enrichMessagesWithLinkPreviewMap(fetched.messages, linkPreviews.previewsByMessage)
      : fetched.messages
    const context = await this.messageFormatter.formatMessagesWithAttachments(
      this.pool,
      target.workspaceId,
      messages,
      attachmentsByMessageId
    )
    const existingTitles = fetched.siblings
      .filter((stream) => stream.id !== target.targetId && stream.displayName)
      .slice(0, DYNAMIC_NAMING_MAX_EXISTING_TITLES)
      .map((stream) => stream.displayName!)
    return {
      context,
      currentTitle: target.title,
      existingTitles,
      sharedRootStreamId: fetched.sharedRootStreamId,
    }
  }

  async applyRename(client: PoolClient, target: DynamicNamingTargetSnapshot, title: string): Promise<number | null> {
    if (!isStreamTargetSnapshot(target)) return null
    return applyStreamDisplayNameRename(client, target, title)
  }
}

export async function applyStreamDisplayNameRename(
  client: PoolClient,
  target: StreamBackedTargetSnapshot,
  title: string
): Promise<number | null> {
  const named = await StreamRepository.updateDisplayName(client, {
    workspaceId: target.workspaceId,
    streamId: target.targetId,
    displayName: title,
    source: TitleSources.GENERATED,
    expectedRevision: target.titleRevision,
    expectedSource: target.titleSource,
  })
  if (!named) return null

  const effective = await resolveEffectiveAccessStream(client, target.stream)
  const visibility =
    target.stream.rootStreamId && effective.id !== target.stream.rootStreamId
      ? Visibilities.PRIVATE
      : effective.visibility
  await OutboxRepository.insert(client, "stream:display_name_updated", {
    workspaceId: target.workspaceId,
    streamId: target.targetId,
    displayName: title,
    visibility,
    streamType: target.stream.type,
    source: TitleSources.GENERATED,
    revision: named.displayNameRevision!,
  })
  return named.displayNameRevision ?? null
}
