import { useMemo } from "react"
import type { ActiveAgentSession } from "@threahq/types"
import type { BoardEventRow } from "@/lib/board/board-event-rows"
import { getSessionId } from "@/components/timeline/session-grouping"
import { useAgentSessionActivities } from "@/stores/agent-activity-store"

export function useConversationRunningChip(
  workspaceId: string,
  eventRows: readonly BoardEventRow[]
): readonly ActiveAgentSession[] {
  const sessionIds = useMemo(
    () =>
      eventRows.flatMap((row) => {
        if (row.kind !== "session") return []
        const sessionId = row.events.reduce<string | null>((found, event) => found ?? getSessionId(event), null)
        return sessionId ? [sessionId] : []
      }),
    [eventRows]
  )
  return useAgentSessionActivities(workspaceId, sessionIds)
}
