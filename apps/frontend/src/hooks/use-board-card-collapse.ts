import { useCallback } from "react"
import { composeBlockCollapseKey } from "@/lib/markdown/markdown-block-context"
import { setBlockCollapse, useBlockCollapseStore } from "@/lib/markdown/collapse-cache"

export interface BoardCardCollapseState {
  collapsed: boolean
  toggle: () => void
}

export function useBoardCardCollapse(conversationId: string, collapsedByDefault: boolean): BoardCardCollapseState {
  const key = composeBlockCollapseKey(conversationId, "board-card", "")
  const persisted = useBlockCollapseStore(key)
  const collapsed = persisted ?? collapsedByDefault

  const toggle = useCallback(() => {
    setBlockCollapse(key, conversationId, "board-card", !collapsed)
  }, [key, conversationId, collapsed])

  return { collapsed, toggle }
}
