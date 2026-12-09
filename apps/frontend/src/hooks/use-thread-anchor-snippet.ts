import { useLiveQuery } from "dexie-react-hooks"
import { E2E_PLACEHOLDER_CONTENT_MARKDOWN, StreamTypes } from "@threahq/types"
import { db, type CachedStream } from "@/db"
import { useStreamFromStore } from "@/stores/stream-store"
import { getStreamName } from "@/lib/streams"
import { stripMarkdownToInline } from "@/lib/markdown"

const pickUnnamedThreadAnchor = (row: CachedStream) => ({
  unnamedThread: row.type === StreamTypes.THREAD && !row.e2eEnabled && getStreamName(row) === null,
  parentStreamId: row.parentStreamId,
  anchorId: row.parentAnchorId ?? row.parentMessageId ?? null,
})

export function useThreadAnchorSnippet(workspaceId: string, streamId: string): string | null {
  const thread = useStreamFromStore(workspaceId, streamId, pickUnnamedThreadAnchor)
  const lookup = thread?.unnamedThread ? thread : null
  return useLiveQuery(
    async () => {
      if (!lookup?.parentStreamId || !lookup.anchorId) return null
      const events = await db.events
        .where("[workspaceId+payload.messageId]")
        .equals([workspaceId, lookup.anchorId])
        .toArray()
      const anchor = events.find(
        (event) => event.streamId === lookup.parentStreamId && event.eventType === "message_created"
      )
      const payload = anchor?.payload as { contentMarkdown?: unknown; deletedAt?: unknown } | undefined
      const markdown = payload?.contentMarkdown
      if (payload?.deletedAt || typeof markdown !== "string" || markdown === E2E_PLACEHOLDER_CONTENT_MARKDOWN)
        return null
      return stripMarkdownToInline(markdown) || null
    },
    [workspaceId, lookup?.parentStreamId, lookup?.anchorId],
    null
  )
}
