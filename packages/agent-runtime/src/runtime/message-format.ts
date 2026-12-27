import type { ModelMessage } from "ai"
import {
  AuthorTypes,
  formatDate,
  formatTime,
  getDateKey,
  type AuthorType,
  type ChartData,
  type DateFormat,
  type DiagramData,
  type TableData,
  type TimeFormat,
} from "@threahq/types"
import { formatAttachImageTag, formatAttachTag, formatMsgAuthorTag } from "./pointer-tags"

export interface FormattableAttachment {
  id: string
  filename: string
  mimeType: string
  extraction?: {
    contentType: string
    summary: string
    fullText: string | null
    structuredData: ChartData | TableData | DiagramData | null
  } | null
}

export interface FormattableMessage {
  id: string
  authorId: string
  authorType: AuthorType
  createdAt: Date
  contentMarkdown: string
  attachments?: FormattableAttachment[]
  reactions?: Record<string, string[]>
}

export interface MessageFormatTemporal {
  timezone: string
  dateFormat: DateFormat
  timeFormat: TimeFormat
}

export function formatMessagesWithTemporal(
  messages: FormattableMessage[],
  options: { selfId: string; temporal?: MessageFormatTemporal; actorNames: Map<string, string> }
): ModelMessage[] {
  const { selfId, temporal, actorNames: names } = options

  const imageIndexById = new Map<string, number>()
  let nextImageIndex = 1
  for (const m of messages) {
    if (!m.attachments) continue
    for (const a of m.attachments) {
      if (a.mimeType.startsWith("image/") && !imageIndexById.has(a.id)) {
        imageIndexById.set(a.id, nextImageIndex++)
      }
    }
  }

  const result: ModelMessage[] = []
  let currentDateKey: string | null = null

  for (const msg of messages) {
    if (msg.authorId === selfId) {
      result.push({
        role: "assistant",
        content: formatMessageContent(msg, `${idTag(msg)} `, imageIndexById, names),
      })
      continue
    }

    let whenPrefix = ""
    if (temporal) {
      const msgDateKey = getDateKey(msg.createdAt, temporal.timezone)
      if (msgDateKey !== currentDateKey) {
        whenPrefix = `[Date: ${formatDate(msg.createdAt, temporal.timezone, temporal.dateFormat)}]\n`
        currentDateKey = msgDateKey
      }
      whenPrefix += `(${formatTime(msg.createdAt, temporal.timezone, temporal.timeFormat)}) `
    }
    const authorName = names.get(msg.authorId) ?? (msg.authorType === AuthorTypes.SYSTEM ? "System" : "Unknown")

    result.push({
      role: "user",
      content: formatMessageContent(msg, `${idTag(msg)} ${whenPrefix}[@${authorName}] `, imageIndexById, names),
    })
  }

  return result
}

function idTag(msg: FormattableMessage): string {
  return formatMsgAuthorTag(msg.id, msg.authorId)
}

function formatStructuredData(data: ChartData | TableData | DiagramData | null): string | null {
  if (!data) return null

  if ("rows" in data && Array.isArray(data.rows) && data.rows.length > 10) {
    const truncated = {
      ...data,
      rows: data.rows.slice(0, 10),
      _truncated: `${data.rows.length - 10} more rows`,
    }
    return `  Parsed: ${JSON.stringify(truncated)}`
  }

  return `  Parsed: ${JSON.stringify(data)}`
}

function formatAttachmentDescription(att: FormattableAttachment, imageIndexById: Map<string, number>): string {
  const isImage = att.mimeType.startsWith("image/")
  const imageIndex = isImage ? imageIndexById.get(att.id) : undefined
  const idTag = isImage && imageIndex ? formatAttachImageTag(att.id, imageIndex) : formatAttachTag(att.id)
  let desc = isImage
    ? `[Image: ${att.filename} (${idTag})]`
    : `[Attachment: ${att.filename} (${att.mimeType}, ${idTag})]`

  if (att.extraction) {
    desc += `\n  Content type: ${att.extraction.contentType}`
    desc += `\n  Summary: ${att.extraction.summary}`
    if (att.extraction.fullText) {
      desc += `\n  ${isImage ? "Text in image" : "Full content"}: ${att.extraction.fullText}`
    }
    const structuredStr = formatStructuredData(att.extraction.structuredData)
    if (structuredStr) {
      desc += `\n${structuredStr}`
    }
  }

  return desc
}

function formatMessageContent(
  msg: FormattableMessage,
  textPrefix: string,
  imageIndexById: Map<string, number>,
  actorNames: Map<string, string>
): string {
  let content = textPrefix + msg.contentMarkdown

  if (msg.attachments && msg.attachments.length > 0) {
    const descriptions = msg.attachments.map((a) => formatAttachmentDescription(a, imageIndexById))
    content += "\n\n" + descriptions.join("\n\n")
  }

  const reactionLine = formatReactions(msg.reactions ?? {}, actorNames)
  if (reactionLine) {
    content += "\n" + reactionLine
  }

  return content
}

function formatReactions(reactions: Record<string, string[]>, actorNames: Map<string, string>): string | null {
  const entries = Object.entries(reactions).filter(([, userIds]) => userIds.length > 0)
  if (entries.length === 0) return null

  const parts = entries.map(([emoji, userIds]) => {
    const who = userIds.map((id) => actorNames.get(id) ?? "someone").join(", ")
    return `${emoji} by ${who}`
  })
  return `[Reactions: ${parts.join("; ")}]`
}
