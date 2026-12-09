import { useCallback, useEffect, useSyncExternalStore } from "react"
import { useLocation, useNavigationType } from "react-router-dom"
import { useAuth } from "@/auth"
import { hiddenStreamIds } from "@/lib/streams"
import { useWorkspaceStreams, useWorkspaceStreamsLoaded } from "@/stores/workspace-store"
import {
  EMPTY_JOURNAL,
  isJournaledPath,
  journalPath,
  journalTouchesStream,
  journalTarget,
  journalVisit,
  readJournal,
  recentStreams,
  subscribeJournal,
  type JournalStep,
  type NavigationJournal,
  type RecentStream,
} from "@/lib/navigation-journal"

export type { JournalStep }

export function useRecordNavigationJournal(workspaceId: string | undefined): void {
  const { user } = useAuth()
  const { pathname, search, state } = useLocation()
  const navigationType = useNavigationType()
  const cachedStreams = useWorkspaceStreams(workspaceId ?? "")
  const streamsLoaded = useWorkspaceStreamsLoaded(workspaceId)

  const journalCursor: unknown = (state as { journalCursor?: unknown } | null)?.journalCursor
  const cursorHint = typeof journalCursor === "number" ? journalCursor : undefined

  useEffect(() => {
    if (!user || !workspaceId || !streamsLoaded) return
    if (!isJournaledPath(pathname, workspaceId)) return
    const path = journalPath({ pathname, search })
    if (journalTouchesStream(path, workspaceId, hiddenStreamIds(cachedStreams))) return
    journalVisit(user.id, workspaceId, path, { cursorHint, navigationType })
  }, [user, workspaceId, streamsLoaded, pathname, search, cursorHint, navigationType, cachedStreams])
}

export interface NavigationJournalView {
  back: JournalStep | null
  forward: JournalStep | null
  recent: RecentStream[]
  step: (target: JournalStep) => void
}

export function useNavigationJournal(workspaceId: string): NavigationJournalView {
  const { user } = useAuth()
  const userId = user?.id

  const subscribe = useCallback(
    (listener: () => void) => (userId ? subscribeJournal(userId, workspaceId, listener) : () => {}),
    [userId, workspaceId]
  )
  const getSnapshot = useCallback(
    (): NavigationJournal => (userId ? readJournal(userId, workspaceId) : EMPTY_JOURNAL),
    [userId, workspaceId]
  )
  const journal = useSyncExternalStore(subscribe, getSnapshot)
  const step = useCallback(
    (target: JournalStep) => {
      if (!userId) return
      journalVisit(userId, workspaceId, target.to, { cursorHint: target.state.journalCursor, navigationType: "PUSH" })
    },
    [userId, workspaceId]
  )

  return {
    back: journalTarget(journal, -1),
    forward: journalTarget(journal, 1),
    recent: recentStreams(journal, workspaceId),
    step,
  }
}
