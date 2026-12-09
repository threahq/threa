import { useMemo } from "react"
import type { Activity } from "@threahq/types"

export function isActivityUnread(activity: Activity): boolean {
  return !activity.isSelf && !activity.readAt
}

const latchByWorkspace = new Map<string, Set<string>>()

export function resetActivitySectionLatch(): void {
  latchByWorkspace.clear()
}

export interface ActivitySections {
  unread: Activity[]
  read: Activity[]
  stillUnreadCount: number
}

export function partitionActivitySections(workspaceId: string, activities: readonly Activity[]): ActivitySections {
  let latch = latchByWorkspace.get(workspaceId)
  if (!latch) {
    latch = new Set()
    latchByWorkspace.set(workspaceId, latch)
  }

  const unread: Activity[] = []
  const read: Activity[] = []
  let stillUnreadCount = 0

  for (const activity of activities) {
    if (isActivityUnread(activity)) {
      latch.add(activity.id)
      stillUnreadCount++
    }
    if (latch.has(activity.id)) unread.push(activity)
    else read.push(activity)
  }

  return { unread, read, stillUnreadCount }
}

export function useActivitySections(workspaceId: string, activities: Activity[] | undefined): ActivitySections {
  return useMemo(() => partitionActivitySections(workspaceId, activities ?? []), [workspaceId, activities])
}
