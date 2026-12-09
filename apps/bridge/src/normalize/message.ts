import { escapeLinkLabel, logger, slackPayloadToMarkdown } from "@threahq/backend-common"
import { INGEST_MAX_MARKDOWN_CHARS, toIngestText, type IngestOp } from "@threahq/types"
import type { SlackMessage } from "../slack/types"
import { slackTsToIso, slackTsToMicros } from "./ops"
import { slackPermalink } from "./permalink"

const INGESTED_SUBTYPES = new Set(["thread_broadcast", "me_message", "file_share"])

export type MessageVerdict = { ingest: true; authorId: string } | { ingest: false; reason: string }

export function classifyMessage(message: SlackMessage): MessageVerdict {
  if (message.bot_id !== undefined || message.subtype === "bot_message") return { ingest: false, reason: "bot_message" }
  if (message.subtype !== undefined && !INGESTED_SUBTYPES.has(message.subtype)) {
    return { ingest: false, reason: `subtype:${message.subtype}` }
  }
  if (!message.user) return { ingest: false, reason: "no_author" }
  return { ingest: true, authorId: message.user }
}

export function messageExternalId(channelId: string, ts: string): string {
  return `${channelId}:${ts}`
}

export function isTombstone(message: SlackMessage): boolean {
  return message.subtype === "tombstone"
}

export function messageDeleteOp(
  channelId: string,
  ts: string,
  deletedMicros: number
): Extract<IngestOp, { op: "message.delete" }> {
  return {
    op: "message.delete",
    externalId: messageExternalId(channelId, ts),
    containerExternalId: channelId,
    deletedAt: new Date(Math.floor(deletedMicros / 1000)).toISOString(),
    version: deletedMicros,
  }
}

export function replyParentTs(message: SlackMessage): string | null {
  return message.thread_ts !== undefined && message.thread_ts !== message.ts ? message.thread_ts : null
}

export function messageReferences(message: SlackMessage): { userIds: string[]; channelIds: string[] } {
  const userIds = new Set<string>()
  const channelIds = new Set<string>()
  slackPayloadToMarkdown(message, {
    userRef: (id) => {
      userIds.add(id)
      return id
    },
    channelRef: (id) => {
      channelIds.add(id)
      return id
    },
  })
  return { userIds: [...userIds], channelIds: [...channelIds] }
}

export interface MentionNames {
  user: (slackUserId: string) => string | null
  channel: (channelId: string, label: string | null) => string | null
}

function ingestableMarkdown(markdown: string, externalId: string): string {
  const clean = toIngestText(markdown)
  if (clean.length <= INGEST_MAX_MARKDOWN_CHARS) return clean
  const lastKept = clean.charCodeAt(INGEST_MAX_MARKDOWN_CHARS - 1)
  const end = lastKept >= 0xd800 && lastKept <= 0xdbff ? INGEST_MAX_MARKDOWN_CHARS - 1 : INGEST_MAX_MARKDOWN_CHARS
  logger.warn(
    { externalId, length: clean.length, limit: INGEST_MAX_MARKDOWN_CHARS },
    "Slack message is longer than ingest allows; cut at the limit"
  )
  return clean.slice(0, end)
}

export function messageUpsertOp(params: {
  channelId: string
  message: SlackMessage
  authorId: string
  teamUrl: string
  names: MentionNames
}): Extract<IngestOp, { op: "message.upsert" }> | null {
  const { channelId, message, names } = params
  const externalId = messageExternalId(channelId, message.ts)
  const rendered = slackPayloadToMarkdown(message, {
    userRef: (id, label) => `[@${escapeLinkLabel(label ?? names.user(id) ?? id)}](user:${id})`,
    channelRef: (id, label) => `[#${escapeLinkLabel(names.channel(id, label) ?? id)}](channel:${id})`,
  })
  if ("error" in rendered) return null

  const parentTs = replyParentTs(message)
  const createdMicros = slackTsToMicros(message.ts)
  return {
    op: "message.upsert",
    externalId,
    containerExternalId: channelId,
    threadParentExternalId: parentTs === null ? null : messageExternalId(channelId, parentTs),
    authorExternalId: params.authorId,
    createdAt: slackTsToIso(message.ts),
    editedAt: message.edited ? slackTsToIso(message.edited.ts) : null,
    orderKey: createdMicros,
    markdown: ingestableMarkdown(rendered.markdown, externalId),
    permalink: slackPermalink({ teamUrl: params.teamUrl, channelId, ts: message.ts, threadTs: parentTs }),
    version: message.edited ? Math.max(createdMicros, slackTsToMicros(message.edited.ts)) : createdMicros,
  }
}
