import type { ModelMessage } from "ai"
import { AuthorTypes, StreamTypes, type ChartData, type DiagramData, type TableData } from "@threahq/types"
import { formatDate, formatTime, getDateKey } from "@threahq/backend-common"
import type { AttachmentContext, MessageWithAttachments, StreamContext } from "../../context-builder"
import { formatAttachImageTag, formatAttachTag, formatMsgAuthorTag } from "../../pointer-tags"

export function formatMessagesWithTemporal(
  messages: MessageWithAttachments[],
  context: StreamContext,
  actorNames?: Map<string, string>
): ModelMessage[] {
  const temporal = context.temporal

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

  const names = new Map<string, string>()
  if (context.participants) {
    for (const p of context.participants) {
      names.set(p.id, p.name)
    }
  }
  if (actorNames) {
    for (const [id, name] of actorNames) names.set(id, name)
  }

  if (!temporal) {
    return messages.map((m) => ({
      role: m.authorType === AuthorTypes.USER ? ("user" as const) : ("assistant" as const),
      content: formatMessageContent(m, `${idTag(m)} `, imageIndexById, names),
    }))
  }

  const authorNames = names

  const result: ModelMessage[] = []
  let currentDateKey: string | null = null

  for (const msg of messages) {
    const role = msg.authorType === AuthorTypes.USER ? ("user" as const) : ("assistant" as const)

    if (msg.authorType === AuthorTypes.USER) {
      const msgDateKey = getDateKey(msg.createdAt, temporal.timezone)
      let dateBoundaryPrefix = ""
      if (msgDateKey !== currentDateKey) {
        const dateStr = formatDate(msg.createdAt, temporal.timezone, temporal.dateFormat)
        dateBoundaryPrefix = `[Date: ${dateStr}]\n`
        currentDateKey = msgDateKey
      }

      const time = formatTime(msg.createdAt, temporal.timezone, temporal.timeFormat)
      const authorName = authorNames.get(msg.authorId) ?? "Unknown"
      const hasMultipleUsers = context.streamType === StreamTypes.CHANNEL || context.streamType === StreamTypes.DM
      const namePrefix = hasMultipleUsers ? `[@${authorName}] ` : ""
      const textPrefix = `${idTag(msg)} ${dateBoundaryPrefix}(${time}) ${namePrefix}`

      result.push({
        role,
        content: formatMessageContent(msg, textPrefix, imageIndexById, names),
      })
    } else {
      result.push({
        role,
        content: formatMessageContent(msg, `${idTag(msg)} `, imageIndexById, names),
      })
    }
  }

  return result
}

function idTag(msg: MessageWithAttachments): string {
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

function formatAttachmentDescription(att: AttachmentContext, imageIndexById: Map<string, number>): string {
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
  msg: MessageWithAttachments,
  textPrefix: string = "",
  imageIndexById: Map<string, number> = new Map(),
  actorNames: Map<string, string> = new Map()
): string {
  let content = textPrefix + msg.contentMarkdown

  if (msg.attachments && msg.attachments.length > 0) {
    const descriptions = msg.attachments.map((a) => formatAttachmentDescription(a, imageIndexById))
    content += "\n\n" + descriptions.join("\n\n")
  }

  const reactionLine = formatReactions(msg.reactions, actorNames)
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
