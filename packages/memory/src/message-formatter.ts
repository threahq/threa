import type { Querier } from "@threahq/backend-common"
import type { RecordMessage } from "@threahq/record"
import { formatRelativeDate, escapeXmlAttr } from "@threahq/backend-common"
import type { ActorDirectory } from "./host"

export type FormattableMessage = Pick<RecordMessage, "id" | "authorType" | "authorId" | "contentMarkdown" | "createdAt">

export interface FormattableAttachment {
  filename: string
  extraction: { contentType: string; summary: string } | null
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
}

export interface RenderableMessage {
  id: string
  authorType: string
  authorId: string
  authorName: string
  contentMarkdown: string
  createdAt: Date
}

export interface RenderMessageOptions {
  includeIds?: boolean
  relativeTo?: Date
}

export function renderMessagesXml(messages: RenderableMessage[], options?: RenderMessageOptions): string {
  if (messages.length === 0) return "<messages></messages>"
  return `<messages>\n${messages.map((m) => renderMessageXml(m, options)).join("\n")}\n</messages>`
}

function renderMessageXml(m: RenderableMessage, options?: RenderMessageOptions): string {
  const idAttr = options?.includeIds ? `id="${escapeXmlAttr(m.id)}" ` : ""
  const ageAttr = options?.relativeTo
    ? ` age="${escapeXmlAttr(formatRelativeDate(m.createdAt, options.relativeTo))}"`
    : ""
  return `<message ${idAttr}authorType="${m.authorType}" authorId="${m.authorId}" authorName="${escapeXmlAttr(m.authorName)}" createdAt="${m.createdAt.toISOString()}"${ageAttr}>${escapeXml(m.contentMarkdown)}</message>`
}

export class MessageFormatter {
  constructor(private readonly actors: ActorDirectory) {}

  async formatMessages(
    client: Querier,
    workspaceId: string,
    messages: FormattableMessage[],
    options?: RenderMessageOptions
  ): Promise<string> {
    if (messages.length === 0) return "<messages></messages>"

    const nameById = await this.resolveAuthorNames(client, workspaceId, messages)

    return renderMessagesXml(
      messages.map((m) => ({
        id: m.id,
        authorType: m.authorType,
        authorId: m.authorId,
        authorName: nameById.get(m.authorId) ?? "Unknown",
        contentMarkdown: m.contentMarkdown,
        createdAt: m.createdAt,
      })),
      options
    )
  }

  private resolveAuthorNames(
    client: Querier,
    workspaceId: string,
    messages: FormattableMessage[]
  ): Promise<Map<string, string>> {
    return this.actors.displayNames(
      client,
      workspaceId,
      messages.map((m) => ({ kind: m.authorType, id: m.authorId }))
    )
  }

  async formatMessagesInline(
    client: Querier,
    workspaceId: string,
    messages: FormattableMessage[],
    options?: { includeIds?: boolean }
  ): Promise<string> {
    if (messages.length === 0) return ""

    const nameById = await this.resolveAuthorNames(client, workspaceId, messages)

    const formatted = messages.map((m) => {
      const authorName = nameById.get(m.authorId) ?? "Unknown"
      const idPrefix = options?.includeIds ? `[ID:${m.id}] ` : ""
      const timestamp = m.createdAt.toISOString()
      return `${idPrefix}[${timestamp}] [${m.authorType}] ${authorName}: ${m.contentMarkdown}`
    })

    return formatted.join("\n\n")
  }

  async formatMessagesWithAttachments(
    client: Querier,
    workspaceId: string,
    messages: FormattableMessage[],
    attachmentsByMessageId: Map<string, FormattableAttachment[]>
  ): Promise<string> {
    if (messages.length === 0) return "<messages></messages>"

    const nameById = await this.resolveAuthorNames(client, workspaceId, messages)

    const formatted = messages.map((m) => {
      const authorName = nameById.get(m.authorId) ?? "Unknown"
      const attachments = attachmentsByMessageId.get(m.id) ?? []

      const attachmentTags = attachments
        .filter((a) => a.extraction !== null)
        .map((a) => {
          const ext = a.extraction!
          return `<attachment filename="${escapeXmlAttr(a.filename)}" contentType="${escapeXmlAttr(ext.contentType)}">${escapeXml(ext.summary)}</attachment>`
        })
        .join("\n")

      const content = attachmentTags
        ? `${escapeXml(m.contentMarkdown)}\n${attachmentTags}`
        : escapeXml(m.contentMarkdown)

      return `<message authorType="${m.authorType}" authorId="${m.authorId}" authorName="${escapeXmlAttr(authorName)}" createdAt="${m.createdAt.toISOString()}">\n${content}\n</message>`
    })

    return `<messages>\n${formatted.join("\n")}\n</messages>`
  }
}
