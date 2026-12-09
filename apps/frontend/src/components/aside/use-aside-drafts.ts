import { useCallback, useMemo } from "react"
import { useDraftsFromStore } from "@/stores/draft-store"
import { draftInlineText } from "@/lib/drafts/decryption"
import { isEmptyContent } from "@/lib/prosemirror-utils"
import { parseAsideDraftScope } from "@/lib/drafts/aside-scope"
import { purgeScopeDrafts } from "@/hooks/use-draft-message"

export interface AsideDraftRow {
  id: string
  scope: string
  preview: string
  clientUpdatedAt: number
  isEmpty: boolean
}

export function useAsideDrafts(workspaceId: string, asideId: string): AsideDraftRow[] {
  const drafts = useDraftsFromStore(workspaceId)
  return useMemo(
    () =>
      drafts
        .filter((draft) => parseAsideDraftScope(draft.scope)?.asideId === asideId)
        .map((draft) => ({
          id: draft.id,
          scope: draft.scope,
          preview: draftInlineText(draft.contentJson),
          clientUpdatedAt: draft.clientUpdatedAt,
          isEmpty: isEmptyContent(draft.contentJson),
        }))
        .sort((a, b) => b.clientUpdatedAt - a.clientUpdatedAt),
    [drafts, asideId]
  )
}

export function useDeleteAsideDraft(workspaceId: string): (scope: string) => Promise<void> {
  return useCallback((scope: string) => purgeScopeDrafts(workspaceId, scope), [workspaceId])
}
