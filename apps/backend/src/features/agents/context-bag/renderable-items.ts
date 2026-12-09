import type { Querier } from "../../../db"
import { LinkPreviewStatuses, type AttachmentSummary } from "@threahq/types"
import { AttachmentRepository } from "../../attachments"
import { LinkPreviewRepository } from "../../link-previews"
import { renderLinkPreviewContext } from "@threahq/memory"
import type { Message } from "../../messaging"
import { resolveActorNames } from "../actor-names"
import { fingerprintContent, fingerprintManifest as fingerprintInputs } from "./fingerprint"
import type { RenderableMessage, SummaryInput } from "./types"

export interface HydratedItems {
  items: RenderableMessage[]
  inputs: SummaryInput[]
  fingerprint: string
}

export async function hydrateRenderableItems(
  db: Querier,
  workspaceId: string,
  messages: Message[]
): Promise<HydratedItems> {
  const authorIds = new Set(messages.map((m) => m.authorId))
  const messageIds = messages.map((m) => m.id)
  const [authorNames, attachmentsByMessage, linkPreviewsByMessage] = await Promise.all([
    resolveActorNames(db, workspaceId, authorIds),
    AttachmentRepository.findByMessageIds(db, workspaceId, messageIds),
    LinkPreviewRepository.findByMessageIds(db, workspaceId, messageIds),
  ])

  const items: RenderableMessage[] = messages.map((m) => {
    const messageAttachments = attachmentsByMessage.get(m.id)
    const attachments: AttachmentSummary[] | undefined =
      messageAttachments && messageAttachments.length > 0
        ? [...messageAttachments]
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((a) => ({
              id: a.id,
              filename: a.filename,
              mimeType: a.mimeType,
              sizeBytes: a.sizeBytes,
            }))
        : undefined
    const linkPreviews = (linkPreviewsByMessage.get(m.id) ?? []).filter(
      (preview) => preview.status === LinkPreviewStatuses.COMPLETED
    )
    return {
      messageId: m.id,
      authorId: m.authorId,
      authorName: authorNames.get(m.authorId) ?? "Unknown",
      contentMarkdown: m.contentMarkdown,
      createdAt: m.createdAt.toISOString(),
      editedAt: m.editedAt?.toISOString() ?? null,
      sequence: m.sequence,
      ...(attachments && { attachments }),
      ...(linkPreviews.length > 0 && { linkPreviews }),
    }
  })

  const inputs: SummaryInput[] = items.map((item) => ({
    messageId: item.messageId,
    contentFingerprint: fingerprintContent(item.contentMarkdown + renderLinkPreviewContext(item.linkPreviews ?? [])),
    editedAt: item.editedAt,
    deleted: false,
  }))

  return { items, inputs, fingerprint: fingerprintInputs(inputs) }
}
