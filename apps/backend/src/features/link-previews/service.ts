import type { Pool } from "pg"
import pLimit from "p-limit"
import { logger } from "@threahq/backend-common"
import { withTransaction } from "../../db"
import { linkPreviewId } from "../../lib/id"
import type {
  ConversationLinkPreviewData,
  DelegationLinkPreviewData,
  InAppLinkPreviewData,
  LinkPreviewContentType,
  LinkPreviewSummary,
  MessageLinkPreviewData,
  JSONContent,
} from "@threahq/types"
import { getAvatarUrl, isInAppLinkContentType, stripMarkdownToInline, StreamTypes } from "@threahq/types"
import { LinkPreviewRepository, type LinkPreview, type UpdateLinkPreviewParams } from "./repository"
import { MessageRepository } from "../messaging"
import { UserRepository } from "../workspaces"
import type { StreamService } from "../streams"
import { StreamMemberRepository } from "../streams"
import { ConversationRepository, type MemoExplorerService } from "@threahq/memory"
import type { DelegationService } from "../delegations"
import { resolveUserAccessibleStreamIds } from "../search"
import { OutboxRepository, type LinkPreviewReadyOutboxPayload } from "../../lib/outbox"
import { extractUrls, normalizeUrl, detectContentType, parseInAppLink, type InAppLinkRef } from "./url-utils"
import { MAX_PREVIEWS_PER_MESSAGE, getAppOrigins } from "./config"

const CONTENT_PREVIEW_MAX_LENGTH = 200

function buildPreviewSnippet(markdown: string): string {
  const text = stripMarkdownToInline(markdown)
  return text.length > CONTENT_PREVIEW_MAX_LENGTH ? text.slice(0, CONTENT_PREVIEW_MAX_LENGTH) + "…" : text
}

const IN_APP_RESOLVE_CONCURRENCY = 8

export interface LinkPreviewServiceDeps {
  pool: Pool
  streamService: StreamService
  memoExplorerService: MemoExplorerService
  delegationService: DelegationService
}

export type ApplyRefreshedMetadataResult =
  | { applied: true }
  | { applied: false; fetchedAt: Date | null; refreshVersion: number }

interface InAppLinkTarget {
  targetWorkspaceId?: string | null
  targetStreamId?: string | null
  targetMessageId?: string | null
  targetMemoId?: string | null
  targetConversationId?: string | null
  targetDelegationId?: string | null
}

function inAppLinkInsertFields(
  ref: InAppLinkRef | null,
  url: string
): {
  contentType: LinkPreviewContentType
  targetWorkspaceId?: string
  targetStreamId?: string
  targetMessageId?: string
  targetMemoId?: string
  targetConversationId?: string
  targetDelegationId?: string
} {
  if (!ref) return { contentType: detectContentType(url) }
  switch (ref.kind) {
    case "message":
      return {
        contentType: "message_link",
        targetWorkspaceId: ref.workspaceId,
        targetStreamId: ref.streamId,
        targetMessageId: ref.messageId,
      }
    case "stream":
      return {
        contentType: "stream_link",
        targetWorkspaceId: ref.workspaceId,
        targetStreamId: ref.streamId,
      }
    case "memo":
      return {
        contentType: "memo_link",
        targetWorkspaceId: ref.workspaceId,
        targetMemoId: ref.memoId,
      }
    case "conversation":
      return {
        contentType: "conversation_link",
        targetWorkspaceId: ref.workspaceId,
        targetConversationId: ref.conversationId,
      }
    case "delegation":
      return {
        contentType: "delegation_link",
        targetWorkspaceId: ref.workspaceId,
        targetDelegationId: ref.delegationId,
      }
  }
}

export class LinkPreviewService {
  constructor(private deps: LinkPreviewServiceDeps) {}

  async extractAndCreatePending(
    workspaceId: string,
    messageId: string,
    contentJson: JSONContent
  ): Promise<Array<{ id: string; url: string }>> {
    const appOrigins = getAppOrigins()
    const urls = extractUrls(contentJson, appOrigins).slice(0, MAX_PREVIEWS_PER_MESSAGE)
    if (urls.length === 0) return []

    return withTransaction(this.deps.pool, async (client) => {
      const results: Array<{ id: string; url: string }> = []

      for (let i = 0; i < urls.length; i++) {
        const url = urls[i]
        const normalized = normalizeUrl(url)
        const ref = parseInAppLink(url, appOrigins)

        const preview = await LinkPreviewRepository.insert(client, {
          id: linkPreviewId(),
          workspaceId,
          url,
          normalizedUrl: normalized,
          ...inAppLinkInsertFields(ref, url),
        })

        await LinkPreviewRepository.linkToMessage(client, workspaceId, messageId, preview.id, i)
        results.push({ id: preview.id, url: preview.url })
      }

      return results
    })
  }

  async replacePreviewsForMessage(
    workspaceId: string,
    messageId: string,
    contentJson: JSONContent
  ): Promise<Array<{ id: string; url: string }>> {
    const appOrigins = getAppOrigins()
    const urls = extractUrls(contentJson, appOrigins).slice(0, MAX_PREVIEWS_PER_MESSAGE)

    return withTransaction(this.deps.pool, async (client) => {
      await LinkPreviewRepository.unlinkAllFromMessage(client, workspaceId, messageId)

      if (urls.length === 0) return []

      const results: Array<{ id: string; url: string }> = []

      for (let i = 0; i < urls.length; i++) {
        const url = urls[i]
        const normalized = normalizeUrl(url)
        const ref = parseInAppLink(url, appOrigins)

        const preview = await LinkPreviewRepository.insert(client, {
          id: linkPreviewId(),
          workspaceId,
          url,
          normalizedUrl: normalized,
          ...inAppLinkInsertFields(ref, url),
        })

        await LinkPreviewRepository.linkToMessage(client, workspaceId, messageId, preview.id, i)
        results.push({ id: preview.id, url: preview.url })
      }

      return results
    })
  }

  async publishEmptyPreviews(workspaceId: string, streamId: string, messageId: string): Promise<void> {
    await OutboxRepository.insert(this.deps.pool, "link_preview:ready", {
      workspaceId,
      streamId,
      messageId,
      previews: [],
    })
  }

  async isCompleted(workspaceId: string, id: string): Promise<boolean> {
    const existing = await LinkPreviewRepository.findById(this.deps.pool, workspaceId, id)
    return existing?.status === "completed"
  }

  async completePreviewsAndPublish(
    workspaceId: string,
    streamId: string,
    messageId: string,
    fetchResults: Array<{ id: string; metadata?: UpdateLinkPreviewParams; skipped: boolean; overwrite?: boolean }>,
    options?: { forcePublish?: boolean }
  ): Promise<void> {
    await withTransaction(this.deps.pool, async (client) => {
      const completedPreviews: LinkPreviewSummary[] = []

      for (const { id, metadata, skipped, overwrite } of fetchResults) {
        if (skipped) {
          const existing = await LinkPreviewRepository.findById(client, workspaceId, id)
          if (existing?.status === "completed") {
            completedPreviews.push(toLinkPreviewSummary(existing, completedPreviews.length))
          }
          continue
        }

        if (!metadata) continue
        const updated = overwrite
          ? await LinkPreviewRepository.overwriteMetadata(client, workspaceId, id, metadata)
          : await LinkPreviewRepository.updateMetadata(client, workspaceId, id, metadata)
        if (updated && updated.status === "completed") {
          completedPreviews.push(toLinkPreviewSummary(updated, completedPreviews.length))
        } else if (!updated) {
          const existing = await LinkPreviewRepository.findById(client, workspaceId, id)
          if (existing?.status === "completed") {
            completedPreviews.push(toLinkPreviewSummary(existing, completedPreviews.length))
          }
        }
      }

      if (completedPreviews.length > 0) {
        await OutboxRepository.insert(client, "link_preview:ready", {
          workspaceId,
          streamId,
          messageId,
          previews: completedPreviews,
        })
      } else if (completedPreviews.length === 0 && options?.forcePublish) {
        await OutboxRepository.insert(client, "link_preview:ready", {
          workspaceId,
          streamId,
          messageId,
          previews: [],
        })
      }
    })
  }

  async applyRefreshedMetadata(
    workspaceId: string,
    previewId: string,
    metadata: UpdateLinkPreviewParams,
    options: { expectedRefreshVersion: number }
  ): Promise<ApplyRefreshedMetadataResult> {
    return withTransaction(this.deps.pool, async (client) => {
      const updated = await LinkPreviewRepository.overwriteMetadata(client, workspaceId, previewId, metadata, options)
      if (!updated) {
        const current = await LinkPreviewRepository.findById(client, workspaceId, previewId)
        return { applied: false, fetchedAt: current?.fetchedAt ?? null, refreshVersion: current?.refreshVersion ?? 0 }
      }

      const messageIds = await LinkPreviewRepository.findMessageIdsByPreviewId(client, workspaceId, previewId)
      if (messageIds.length === 0) return { applied: true }

      const streamIds = await MessageRepository.findStreamIdsByIds(client, workspaceId, messageIds)
      const previewsByMessage = await LinkPreviewRepository.findByMessageIds(client, workspaceId, messageIds)

      const readyEvents: Array<{ eventType: "link_preview:ready"; payload: LinkPreviewReadyOutboxPayload }> = []
      for (const messageId of messageIds) {
        const streamId = streamIds.get(messageId)
        if (!streamId) continue

        const previews = (previewsByMessage.get(messageId) ?? [])
          .filter((preview) => preview.status === "completed")
          .map((preview, index) => toLinkPreviewSummary(preview, index))

        readyEvents.push({
          eventType: "link_preview:ready",
          payload: { workspaceId, streamId, messageId, previews },
        })
      }
      if (readyEvents.length > 0) {
        await OutboxRepository.insertMany(client, readyEvents)
      }
      return { applied: true }
    })
  }

  async recordRefreshCheck(workspaceId: string, previewId: string, expectedRefreshVersion: number): Promise<boolean> {
    return LinkPreviewRepository.touchRefreshCheck(this.deps.pool, workspaceId, previewId, expectedRefreshVersion)
  }

  async getPreviewsForMessage(workspaceId: string, messageId: string): Promise<LinkPreviewSummary[]> {
    const previews = await LinkPreviewRepository.findByMessageId(this.deps.pool, workspaceId, messageId)
    return previews.filter((p) => p.status === "completed").map((p, i) => toLinkPreviewSummary(p, i))
  }

  async getPreviewsForMessages(
    workspaceId: string,
    userId: string,
    messageIds: string[]
  ): Promise<Map<string, LinkPreviewSummary[]>> {
    const previewMap = await LinkPreviewRepository.findByMessageIds(this.deps.pool, workspaceId, messageIds)
    const result = new Map<string, LinkPreviewSummary[]>()

    const pending: Array<{ summary: LinkPreviewSummary; row: LinkPreview }> = []
    for (const [msgId, previews] of previewMap) {
      const completedRows = previews.filter((p) => p.status === "completed")
      if (completedRows.length === 0) continue

      const summaries = completedRows.map((p, i) => toLinkPreviewSummary(p, i))
      completedRows.forEach((row, i) => {
        if (isInAppLinkContentType(row.contentType)) pending.push({ summary: summaries[i], row })
      })
      result.set(msgId, summaries)
    }
    if (pending.length === 0) return result

    let accessibleStreamIds: string[] | undefined
    let memoAccessResolved = true
    if (pending.some((p) => p.row.contentType === "memo_link")) {
      try {
        accessibleStreamIds = await resolveUserAccessibleStreamIds(this.deps.pool, workspaceId, userId, {
          archiveStatus: ["active", "archived"],
        })
      } catch (err) {
        memoAccessResolved = false
        logger.warn(
          { err, workspaceId, userId },
          "Failed to resolve memo preview access; leaving memo previews unbaked"
        )
      }
    }

    const limit = pLimit(IN_APP_RESOLVE_CONCURRENCY)
    await Promise.all(
      pending.map(({ summary, row }) =>
        limit(async () => {
          if (row.contentType === "memo_link" && !memoAccessResolved) return
          try {
            const data = await this.resolveInAppTarget(workspaceId, userId, row.contentType, row, {
              accessibleStreamIds,
            })
            if (data) summary.inAppData = data
          } catch (err) {
            logger.warn({ err, workspaceId, previewId: row.id }, "Failed to bake in-app preview data; leaving unbaked")
          }
        })
      )
    )
    return result
  }

  async dismiss(workspaceId: string, userId: string, messageId: string, linkPreviewId: string): Promise<void> {
    await withTransaction(this.deps.pool, async (client) => {
      const inserted = await LinkPreviewRepository.dismiss(client, workspaceId, userId, messageId, linkPreviewId)
      if (inserted) {
        await OutboxRepository.insert(client, "link_preview:dismissed", {
          workspaceId,
          authorId: userId,
          messageId,
          linkPreviewId,
        })
      }
    })
  }

  async getDismissals(workspaceId: string, userId: string, messageIds: string[]): Promise<Set<string>> {
    return LinkPreviewRepository.findDismissals(this.deps.pool, workspaceId, userId, messageIds)
  }

  async resolveInAppLink(
    workspaceId: string,
    userId: string,
    linkPreviewId: string
  ): Promise<InAppLinkPreviewData | null> {
    const preview = await LinkPreviewRepository.findById(this.deps.pool, workspaceId, linkPreviewId)
    if (!preview) return null
    return this.resolveInAppTarget(workspaceId, userId, preview.contentType, preview)
  }

  async resolveInAppLinkByUrl(workspaceId: string, userId: string, url: string): Promise<InAppLinkPreviewData | null> {
    const ref = parseInAppLink(url, getAppOrigins())
    if (!ref) return null
    const { contentType, ...target } = inAppLinkInsertFields(ref, url)
    return this.resolveInAppTarget(workspaceId, userId, contentType, target)
  }

  private resolveInAppTarget(
    workspaceId: string,
    userId: string,
    contentType: LinkPreviewContentType,
    target: InAppLinkTarget,
    opts?: { accessibleStreamIds?: string[] }
  ): Promise<InAppLinkPreviewData | null> {
    switch (contentType) {
      case "message_link":
        return this.resolveMessageTarget(workspaceId, userId, target)
      case "stream_link":
        return this.resolveStreamTarget(workspaceId, userId, target)
      case "memo_link":
        return this.resolveMemoTarget(workspaceId, userId, target, opts?.accessibleStreamIds)
      case "conversation_link":
        return this.resolveConversationTarget(workspaceId, userId, target)
      case "delegation_link":
        return this.resolveDelegationTarget(workspaceId, userId, target)
      default:
        return Promise.resolve(null)
    }
  }

  private async resolveMessageTarget(
    workspaceId: string,
    userId: string,
    target: InAppLinkTarget
  ): Promise<MessageLinkPreviewData | null> {
    const { targetWorkspaceId, targetStreamId, targetMessageId } = target
    if (!targetWorkspaceId || !targetStreamId || !targetMessageId) return null

    if (targetWorkspaceId !== workspaceId) {
      return { kind: "message", accessTier: "cross_workspace" }
    }

    const stream = await this.deps.streamService.tryAccess(targetStreamId, workspaceId, userId)
    if (!stream) {
      return { kind: "message", accessTier: "private" }
    }

    const message = await MessageRepository.findById(this.deps.pool, workspaceId, targetMessageId)
    if (!message || message.deletedAt || message.streamId !== targetStreamId) {
      return { kind: "message", accessTier: "full", deleted: true }
    }

    let authorName: string | undefined
    let authorAvatarUrl: string | undefined
    if (message.authorType === "user") {
      const user = await UserRepository.findById(this.deps.pool, workspaceId, message.authorId)
      if (user) {
        authorName = user.name
        authorAvatarUrl = getAvatarUrl(workspaceId, user.avatarUrl, 64) ?? undefined
      }
    }

    let recipientName: string | undefined
    if (stream.type === "dm") {
      const members = await StreamMemberRepository.list(this.deps.pool, workspaceId, { streamId: targetStreamId })
      const recipientId =
        members.find((m) => m.memberId !== message.authorId && m.memberId !== userId)?.memberId ??
        members.find((m) => m.memberId !== message.authorId)?.memberId
      if (recipientId) {
        recipientName = (await UserRepository.findById(this.deps.pool, workspaceId, recipientId))?.name
      }
    }

    const contentPreview = buildPreviewSnippet(message.contentMarkdown)

    return {
      kind: "message",
      accessTier: "full",
      authorName,
      authorAvatarUrl,
      contentPreview,
      streamName: stream.e2eEnabled ? undefined : (stream.displayName ?? stream.slug ?? undefined),
      streamType: stream.type,
      recipientName,
      authorId: message.authorId,
      authorType: message.authorType,
    }
  }

  private async resolveStreamTarget(
    workspaceId: string,
    userId: string,
    target: InAppLinkTarget
  ): Promise<InAppLinkPreviewData | null> {
    const { targetWorkspaceId, targetStreamId } = target
    if (!targetWorkspaceId || !targetStreamId) return null

    if (targetWorkspaceId !== workspaceId) {
      return { kind: "stream", accessTier: "cross_workspace" }
    }

    const stream = await this.deps.streamService.tryAccess(targetStreamId, workspaceId, userId)
    if (!stream) {
      return { kind: "stream", accessTier: "private" }
    }

    const description = stream.description ? buildPreviewSnippet(stream.description) : undefined

    return {
      kind: "stream",
      accessTier: "full",
      streamName: stream.e2eEnabled ? undefined : (stream.displayName ?? stream.slug ?? undefined),
      streamType: stream.type,
      visibility: stream.visibility,
      description,
    }
  }

  private async resolveMemoTarget(
    workspaceId: string,
    userId: string,
    target: InAppLinkTarget,
    sharedAccessibleStreamIds?: string[]
  ): Promise<InAppLinkPreviewData | null> {
    const { targetWorkspaceId, targetMemoId } = target
    if (!targetWorkspaceId || !targetMemoId) return null

    if (targetWorkspaceId !== workspaceId) {
      return { kind: "memo", accessTier: "cross_workspace" }
    }

    const accessibleStreamIds =
      sharedAccessibleStreamIds ??
      (await resolveUserAccessibleStreamIds(this.deps.pool, workspaceId, userId, {
        archiveStatus: ["active", "archived"],
      }))
    if (accessibleStreamIds.length === 0) {
      return { kind: "memo", accessTier: "private" }
    }
    const memo = await this.deps.memoExplorerService.getById(workspaceId, targetMemoId, {
      accessibleStreamIds,
      userId,
      audiences: [{ kind: "users", userIds: [userId] }],
    })
    if (!memo) {
      return { kind: "memo", accessTier: "private" }
    }

    const abstract = buildPreviewSnippet(memo.memo.abstract)

    return {
      kind: "memo",
      accessTier: "full",
      title: memo.memo.title,
      abstract,
      knowledgeType: memo.memo.knowledgeType,
      sourceStreamName: memo.sourceStream?.name ?? undefined,
    }
  }

  private async resolveConversationTarget(
    workspaceId: string,
    userId: string,
    target: InAppLinkTarget
  ): Promise<ConversationLinkPreviewData | null> {
    const { targetWorkspaceId, targetConversationId } = target
    if (!targetWorkspaceId || !targetConversationId) return null

    if (targetWorkspaceId !== workspaceId) {
      return { kind: "conversation", accessTier: "cross_workspace" }
    }

    const conversation = await ConversationRepository.findById(this.deps.pool, workspaceId, targetConversationId)
    if (!conversation) {
      return { kind: "conversation", accessTier: "private" }
    }

    const stream = await this.deps.streamService.tryAccess(conversation.streamId, workspaceId, userId)
    if (!stream) {
      return { kind: "conversation", accessTier: "private" }
    }

    const summary = conversation.summary ? buildPreviewSnippet(conversation.summary) : undefined
    let topicSummary = conversation.topicSummary ?? undefined
    if (stream.type === StreamTypes.SCRATCHPAD) {
      topicSummary = stream.e2eEnabled ? undefined : (stream.displayName ?? undefined)
    }

    return {
      kind: "conversation",
      accessTier: "full",
      streamId: conversation.streamId,
      topicSummary,
      summary,
      status: conversation.status,
      messageCount: conversation.messageIds.length,
      participantIds: conversation.participantIds,
      streamName: stream.e2eEnabled ? undefined : (stream.displayName ?? stream.slug ?? undefined),
      streamType: stream.type,
    }
  }

  private async resolveDelegationTarget(
    workspaceId: string,
    userId: string,
    target: InAppLinkTarget
  ): Promise<DelegationLinkPreviewData | null> {
    const { targetWorkspaceId, targetDelegationId } = target
    if (!targetWorkspaceId || !targetDelegationId) return null

    if (targetWorkspaceId !== workspaceId) {
      return { kind: "delegation", accessTier: "cross_workspace" }
    }

    const delegation = await this.deps.delegationService.getByIdWithEvent({ workspaceId, id: targetDelegationId })
    if (!delegation) {
      return { kind: "delegation", accessTier: "private" }
    }

    const stream = await this.deps.streamService.tryAccess(delegation.streamId, workspaceId, userId)
    if (!stream) {
      return { kind: "delegation", accessTier: "private" }
    }

    return {
      kind: "delegation",
      accessTier: "full",
      delegationId: delegation.id,
      title: delegation.title,
      status: delegation.status,
      claimedByLabel: delegation.claimedByLabel,
      streamId: delegation.streamId,
      streamType: stream.type,
      createdEventId: delegation.createdEventId,
    }
  }

  async getPreviewById(workspaceId: string, linkPreviewId: string): Promise<LinkPreview | null> {
    return LinkPreviewRepository.findById(this.deps.pool, workspaceId, linkPreviewId)
  }
}

export function toLinkPreviewSummary(preview: LinkPreview, position: number): LinkPreviewSummary {
  return {
    id: preview.id,
    url: preview.url,
    title: preview.title,
    description: preview.description,
    imageUrl: preview.imageUrl,
    faviconUrl: preview.faviconUrl,
    siteName: preview.siteName,
    contentType: preview.contentType,
    previewType: preview.previewType,
    previewData: preview.previewData,
    position,
  }
}
