import type { Pool } from "pg"
import {
  LabelActorTypes,
  LabelableResourceTypes,
  type AttachmentSummary,
  type LabelActor,
  type LabeledMessage,
  type LinkPreviewSummary,
  type MemoEmbedSummary,
} from "@threahq/types"
import { MessageRepository, type Message } from "../messaging"
import { AttachmentRepository, hydrateAttachmentSummaries } from "../attachments"
import { LinkPreviewRepository, toLinkPreviewSummary } from "../link-previews"
import { listAccessibleStreamIds } from "../streams"
import { resolveMemoEmbedSummariesForMessages } from "../memos"
import type { BotChannelService } from "../api-keys"
import { LabelAssignmentRepository } from "./repository"

interface LabelMessageServiceDeps {
  pool: Pool
  botChannelService: BotChannelService
}

export class LabelMessageService {
  private readonly pool: Pool
  private readonly botChannelService: BotChannelService

  constructor(deps: LabelMessageServiceDeps) {
    this.pool = deps.pool
    this.botChannelService = deps.botChannelService
  }

  async listLabeledMessages(workspaceId: string, actor: LabelActor, labelId: string): Promise<LabeledMessage[]> {
    const assignments = await LabelAssignmentRepository.listForLabelAndResourceType(this.pool, {
      workspaceId,
      actorId: actor.id,
      labelId,
      resourceType: LabelableResourceTypes.MESSAGE,
    })
    const messageIds = assignments.map((a) => a.resourceId)
    if (messageIds.length === 0) return []

    const byId = await MessageRepository.findByIds(this.pool, workspaceId, messageIds)
    const ordered = messageIds.map((id) => byId.get(id)).filter((m): m is Message => Boolean(m) && !m!.deletedAt)
    if (ordered.length === 0) return []

    const streamIds = [...new Set(ordered.map((m) => m.streamId))]
    const accessible = await this.accessibleStreamIds(workspaceId, actor, streamIds)
    const visible = ordered.filter((m) => accessible.has(m.streamId))
    if (visible.length === 0) return []

    const ids = visible.map((m) => m.id)
    const [attachmentsByMessage, linkPreviewsByMessage] = await Promise.all([
      AttachmentRepository.findByMessageIds(this.pool, workspaceId, ids),
      LinkPreviewRepository.findByMessageIds(this.pool, workspaceId, ids),
    ])

    const summariesByMessage = await hydrateAttachmentSummaries(this.pool, workspaceId, attachmentsByMessage)
    const memoEmbedsByMessage = await resolveMemoEmbedSummariesForMessages(this.pool, workspaceId, visible)
    return visible.map((message) => {
      const attachments = summariesByMessage.get(message.id) ?? []
      const linkPreviews = (linkPreviewsByMessage.get(message.id) ?? [])
        .filter((p) => p.status === "completed")
        .map((p, i) => toLinkPreviewSummary(p, i))
      return toLabeledMessage(message, attachments, linkPreviews, memoEmbedsByMessage.get(message.id))
    })
  }

  private async accessibleStreamIds(
    workspaceId: string,
    actor: LabelActor,
    candidateIds: string[]
  ): Promise<Set<string>> {
    if (actor.type === LabelActorTypes.BOT) {
      const granted = new Set(await this.botChannelService.getAccessibleStreamIdsForBot(workspaceId, actor.id))
      return new Set(candidateIds.filter((id) => granted.has(id)))
    }
    return listAccessibleStreamIds(this.pool, workspaceId, actor.id, candidateIds)
  }
}

function toLabeledMessage(
  message: Message,
  attachments: AttachmentSummary[],
  linkPreviews: LinkPreviewSummary[],
  memoEmbeds?: MemoEmbedSummary[]
): LabeledMessage {
  return {
    id: message.id,
    streamId: message.streamId,
    authorId: message.authorId,
    authorType: message.authorType,
    contentMarkdown: message.contentMarkdown,
    reactions: message.reactions,
    attachments,
    linkPreviews,
    ...(memoEmbeds && memoEmbeds.length > 0 && { memoEmbeds }),
    createdAt: message.createdAt.toISOString(),
    editedAt: message.editedAt?.toISOString() ?? null,
  }
}
