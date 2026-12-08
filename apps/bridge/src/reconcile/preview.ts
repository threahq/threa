import { classifyMessage, replyParentTs } from "../normalize/message"
import { microsToSlackTs } from "../normalize/ops"
import type { ChannelAllowlist } from "../slack/allowlist"
import { SlackApiError, type SlackClient } from "../slack/client"
import { BACKFILL_MICROS } from "./reconciler"

const DAY_MICROS = 24 * 60 * 60 * 1_000_000

/**
 * One conversation the token lists. `counts` is null when the backfill would not read it: off the allowlist, shared
 * with another organization (memory starts those off), or unreadable (`error`, Slack's code).
 */
export interface PreviewConversation {
  id: string
  name: string | null
  isPrivate: boolean
  isExtShared: boolean
  allowed: boolean
  counts: { topLevel: number; replies: number } | null
  error: string | null
}

export interface BackfillPreview {
  teamId: string
  slackUserId: string
  /** The backfill window's start, as a Slack ts. */
  floorTs: string
  conversations: PreviewConversation[]
  totals: { listed: number; allowed: number; read: number; topLevel: number; replies: number }
  /** One per top-level message memory receives (memory runbook, Cost); replies join their thread's conversation. */
  boundaryExtractionCalls: number
}

/**
 * What an install of `token` would backfill, read from Slack and written nowhere. Top-level messages are those the
 * bridge ingests (`classifyMessage`) in the window. Replies are Slack's `reply_count` of each thread parent in the
 * window, bots and system messages included, which is the set of threads the backfill reads.
 */
export async function previewBackfill(
  deps: { slack: SlackClient; channelAllowlist: ChannelAllowlist; nowMs: number },
  token: string
): Promise<BackfillPreview> {
  const { slack, channelAllowlist } = deps
  const identity = await slack.authTest(token)
  const floorTs = microsToSlackTs(deps.nowMs * 1000 - BACKFILL_MICROS)

  const conversations: PreviewConversation[] = []
  let cursor: string | null = null
  do {
    const page = await slack.usersConversations(token, cursor)
    for (const listed of page.items) {
      const allowed = channelAllowlist.allows(listed.id)
      const row: PreviewConversation = {
        id: listed.id,
        name: listed.name ?? null,
        isPrivate: listed.is_private === true,
        isExtShared: listed.is_ext_shared === true,
        allowed,
        counts: null,
        error: null,
      }
      if (allowed && !row.isExtShared) {
        try {
          row.counts = await countHistory(slack, token, listed.id, floorTs)
        } catch (error) {
          if (!(error instanceof SlackApiError)) throw error
          row.error = error.code
        }
      }
      conversations.push(row)
    }
    cursor = page.nextCursor
  } while (cursor !== null)

  const read = conversations.flatMap((row) => (row.counts ? [row.counts] : []))
  const topLevel = read.reduce((sum, counts) => sum + counts.topLevel, 0)
  return {
    teamId: identity.team_id,
    slackUserId: identity.user_id,
    floorTs,
    conversations,
    totals: {
      listed: conversations.length,
      allowed: conversations.filter((row) => row.allowed).length,
      read: read.length,
      topLevel,
      replies: read.reduce((sum, counts) => sum + counts.replies, 0),
    },
    boundaryExtractionCalls: topLevel,
  }
}

async function countHistory(
  slack: SlackClient,
  token: string,
  channelId: string,
  floorTs: string
): Promise<{ topLevel: number; replies: number }> {
  const counts = { topLevel: 0, replies: 0 }
  let cursor: string | null = null
  do {
    const page = await slack.conversationsHistory(token, { channel: channelId, oldest: floorTs, cursor })
    for (const message of page.items) {
      if (replyParentTs(message) === null && classifyMessage(message).ingest) counts.topLevel += 1
      if (message.thread_ts === message.ts && typeof message.reply_count === "number") {
        counts.replies += message.reply_count
      }
    }
    cursor = page.nextCursor
  } while (cursor !== null)
  return counts
}

function conversationStatus(row: PreviewConversation): string {
  if (!row.allowed) return "off the allowlist"
  if (row.isExtShared) return "Slack Connect: starts off in memory, not read"
  if (row.error !== null) return `not readable: ${row.error}`
  return ""
}

/** The preview as a plain-text table with totals. */
export function renderBackfillPreview(preview: BackfillPreview): string {
  const header = ["CHANNEL", "NAME", "KIND", "ALLOWLISTED", "TOP-LEVEL", "REPLIES", "NOTE"]
  const rows = preview.conversations.map((row) => [
    row.id,
    row.name ?? "",
    row.isPrivate ? "private" : "public",
    row.allowed ? "yes" : "no",
    row.counts ? String(row.counts.topLevel) : "-",
    row.counts ? String(row.counts.replies) : "-",
    conversationStatus(row),
  ])
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column]!.length)))
  const line = (cells: string[]) =>
    cells
      .map((cell, column) => cell.padEnd(widths[column]!))
      .join("  ")
      .trimEnd()
  const { totals } = preview
  return [
    `Team ${preview.teamId}, user ${preview.slackUserId}; backfill window of ${BACKFILL_MICROS / DAY_MICROS} days, from ts ${preview.floorTs}`,
    "",
    line(header),
    ...rows.map(line),
    "",
    `Conversations: ${totals.listed} listed, ${totals.allowed} allowlisted, ${totals.read} read`,
    `Messages in the window: ${totals.topLevel} top-level, ${totals.replies} thread replies`,
    `Expected boundary-extraction calls in memory: ${preview.boundaryExtractionCalls} (one per top-level message; replies join their thread's conversation without one)`,
    "",
  ].join("\n")
}
