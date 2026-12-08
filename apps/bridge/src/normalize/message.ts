import { escapeLinkLabel, logger, slackPayloadToMarkdown } from "@threahq/backend-common"
import { INGEST_MAX_MARKDOWN_CHARS, toIngestText, type IngestOp } from "@threahq/types"
import type { SlackMessage } from "../slack/types"
import { slackTsToIso, slackTsToMicros } from "./ops"
import { slackPermalink } from "./permalink"

/** Subtypes that carry a person's own words (/reference/events/message); every other subtype is skipped. */
const INGESTED_SUBTYPES = new Set(["thread_broadcast", "me_message", "file_share"])

export type MessageVerdict = { ingest: true; authorId: string } | { ingest: false; reason: string }

/**
 * Whether a Slack message, from an event or from history, becomes a memory message. Bot posts are skipped (D9), as are
 * system subtypes (joins, topics, renames) and hidden records; a `file_share` keeps only its text.
 */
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

/**
 * Slack replaces a deleted thread parent that still has replies with a hidden Slackbot message of subtype `tombstone`,
 * announced as `message_changed`, and sends no `message_deleted`: the tombstone is that message's delete.
 */
export function isTombstone(message: SlackMessage): boolean {
  return message.subtype === "tombstone"
}

/** The one `message.delete` shape; `deletedMicros` is both its time and its version. */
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

/** The thread parent's ts for a reply; null for a top-level message and for a thread's own parent (`thread_ts == ts`). */
export function replyParentTs(message: SlackMessage): string | null {
  return message.thread_ts !== undefined && message.thread_ts !== message.ts ? message.thread_ts : null
}

/** The users and channels a message mentions, in its text, blocks and attachments. */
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

/**
 * The names mentions show. `user` names a mention Slack sent without a label. `channel` gets Slack's label, if any,
 * and answers the name to show, or null to show the id.
 */
export interface MentionNames {
  user: (slackUserId: string) => string | null
  channel: (channelId: string, label: string | null) => string | null
}

/**
 * Removes what ingest refuses (NUL, lone surrogates) and cuts markdown that converted over the ingest limit at the
 * limit, never between the halves of a surrogate pair: a body that fails validation could never be delivered.
 */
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

/**
 * The one mapping from a Slack message to its `message.upsert`, shared by events and history reads so both derive the
 * same op for the same state: a replay is `stale`. Order key and first version are the message's `ts` in µs; an edit's
 * version is its `edited.ts`. Mentions become pointer links memory resolves by external id. Null when the message has
 * no text to keep, such as a file shared without a comment.
 */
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
