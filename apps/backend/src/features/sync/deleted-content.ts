import type { ThreadSummary } from "@threahq/types"
import type { Querier } from "../../db"
import type {
  ActivityCreatedOutboxPayload,
  LinkPreviewReadyOutboxPayload,
  SavedUpsertedOutboxPayload,
  StreamActivityOutboxPayload,
} from "../../lib/outbox"
import { contentMessageIds, MessageRepository, withoutDeletedContent } from "../messaging"
import type { SyncLogEntry } from "./repository"

interface LoggedEvent {
  eventType: string
  payload: unknown
}

interface ContentCarrier {
  event?: LoggedEvent
  events?: LoggedEvent[]
  sourceTombstoneEvent?: LoggedEvent
  threadSummary?: ThreadSummary | null
  parentThreadSummary?: ThreadSummary | null
}

interface Excerpt {
  messageId: string | null
  clear: () => void
}

function excerptOf(entry: SyncLogEntry): Excerpt | null {
  switch (entry.eventType) {
    case "activity:created": {
      const { activity } = entry.payload as ActivityCreatedOutboxPayload
      if (!("contentPreview" in activity.context)) return null
      return { messageId: activity.messageId, clear: () => (activity.context.contentPreview = "") }
    }
    case "saved:upserted":
    case "saved_reminder:fired": {
      const { saved } = entry.payload as SavedUpsertedOutboxPayload
      const clear = () => Object.assign(saved, { message: null, unavailableReason: "deleted" })
      return { messageId: saved.messageId, clear }
    }
    case "link_preview:ready": {
      const ready = entry.payload as LinkPreviewReadyOutboxPayload
      return { messageId: ready.messageId, clear: () => (ready.previews = []) }
    }
    default:
      return null
  }
}

async function replaceStalePreviews(db: Querier, workspaceId: string, entries: SyncLogEntry[]): Promise<void> {
  const activities = entries
    .filter((entry) => entry.eventType === "stream:activity")
    .map((entry) => entry.payload as StreamActivityOutboxPayload)
  const keyOf = (placement: { streamId: string; sequence: string }) => `${placement.streamId}:${placement.sequence}`
  const live = new Set((await MessageRepository.findLivePlacements(db, workspaceId, activities)).map(keyOf))
  const stale = activities.filter((activity) => !live.has(keyOf(activity)))
  const latest = await MessageRepository.findLatestLivePreviews(db, workspaceId, [
    ...new Set(stale.map((activity) => activity.streamId)),
  ])
  for (const activity of stale) {
    const { createdAt } = activity.lastMessagePreview
    activity.lastMessagePreview = {
      ...activity.lastMessagePreview,
      content: "",
      ...latest.get(activity.streamId),
      createdAt,
    }
  }
}

export async function clearDeletedContent(db: Querier, workspaceId: string, entries: SyncLogEntry[]): Promise<void> {
  const carriers = entries.flatMap((entry) => (entry.payload ? [entry.payload as ContentCarrier] : []))
  const events = carriers.flatMap((p) => [p.event, p.sourceTombstoneEvent, ...(p.events ?? [])]).filter((e) => !!e)
  const replies = carriers.flatMap((p) => [p.threadSummary, p.parentThreadSummary]).flatMap((s) => s?.latestReply ?? [])
  const excerpts = [
    ...entries.map(excerptOf).filter((excerpt) => excerpt !== null),
    ...replies.map((reply) => ({ messageId: reply.messageId, clear: () => (reply.contentMarkdown = "") })),
  ]

  const messageIds = [...events.flatMap(contentMessageIds), ...excerpts.flatMap((e) => e.messageId ?? [])]
  const deletedAtById = await MessageRepository.findDeletedAt(db, workspaceId, messageIds)
  for (const event of events) event.payload = withoutDeletedContent(event, deletedAtById).payload
  for (const { messageId, clear } of excerpts) if (messageId && deletedAtById.has(messageId)) clear()

  await replaceStalePreviews(db, workspaceId, entries)
}
