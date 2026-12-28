import { useMemo } from "react"
import type { BoardScopeStreamType } from "@threahq/types"
import { useWorkspaceLabelAssignments } from "@/stores/workspace-store"
import { selectLabeledStreamIds } from "@/hooks/use-labels"
import type { BoardDraftScope, BoardScopes } from "@/hooks/use-stable-board-view"
import {
  useBoardCheckedOutDraftScopes,
  useBoardDraftPayloadScopes,
  useBoardSubtopicDraftIndex,
} from "@/hooks/use-scope-draft-preview"
import { parseBoardDraftKey } from "@/lib/board/draft-keys"
import type { BoardFeedSelection } from "@/lib/board/filter-state"
import { BOARD_DRAFTS_ON } from "@/components/board/board-filter-params"

function useIdScope<T extends string>(ids: readonly T[]): { key: string; ids: ReadonlySet<T> } | null {
  const key = [...ids].sort().join(",")
  return useMemo(() => (key ? { key, ids: new Set(key.split(",") as T[]) } : null), [key])
}

function useLabelScope(workspaceId: string, labelIds: string[]) {
  const assignments = useWorkspaceLabelAssignments(workspaceId)
  const key = [...labelIds].sort().join(",")
  return useMemo(() => {
    const streamIds = selectLabeledStreamIds(assignments, key ? key.split(",") : [])
    return streamIds && { key, streamIds }
  }, [assignments, key])
}

function useDraftScope(workspaceId: string, draftsOnly: boolean): BoardDraftScope | null {
  const subtopicDraftIndex = useBoardSubtopicDraftIndex(workspaceId)
  const checkedOut = useBoardCheckedOutDraftScopes(workspaceId)
  const withPayload = useBoardDraftPayloadScopes(workspaceId)
  const { conversations, messages } = useMemo(() => {
    const conversationIds = new Set<string>()
    const messageIds = new Set<string>(subtopicDraftIndex.keys())
    for (const scope of [...withPayload, ...checkedOut]) {
      const parsed = parseBoardDraftKey(scope)
      if (parsed?.kind === "reply" || parsed?.kind === "branch-reply") conversationIds.add(parsed.conversationId)
      if (parsed?.kind === "subtopic") messageIds.add(parsed.messageId)
    }
    return { conversations: [...conversationIds], messages: [...messageIds] }
  }, [subtopicDraftIndex, withPayload, checkedOut])
  const conversationScope = useIdScope(conversations)
  const messageScope = useIdScope(messages)
  return useMemo(
    () =>
      draftsOnly
        ? {
            key: BOARD_DRAFTS_ON,
            conversationIds: conversationScope?.ids ?? new Set(),
            subtopicMessageIds: messageScope?.ids ?? new Set(),
          }
        : null,
    [draftsOnly, conversationScope, messageScope]
  )
}

export function useBoardScopes(workspaceId: string, selection: BoardFeedSelection): BoardScopes {
  const { lens, draftsOnly } = selection
  const scope = useIdScope(selection.scopeStreamIds)
  const types = useIdScope<BoardScopeStreamType>(selection.scopeStreamTypes)
  const excludeStreams = useIdScope(selection.excludeStreamIds)
  const excludeTypes = useIdScope<BoardScopeStreamType>(selection.excludeStreamTypes)
  const labels = useLabelScope(workspaceId, selection.scopeLabelIds)
  const excludeLabels = useLabelScope(workspaceId, selection.excludeLabelIds)
  const drafts = useDraftScope(workspaceId, draftsOnly)
  return useMemo(
    () => ({ lens, scope, types, excludeStreams, excludeTypes, labels, excludeLabels, drafts }),
    [lens, scope, types, excludeStreams, excludeTypes, labels, excludeLabels, drafts]
  )
}
