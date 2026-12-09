import { useCallback, useMemo } from "react"
import {
  composeBlockCollapseKey,
  hashMarkdownBlock,
  useIsInsideCollapsibleBlock,
  useMarkdownBlockContext,
  type MarkdownBlockKind,
} from "./markdown-block-context"
import { setBlockCollapse, useBlockCollapseStore } from "./collapse-cache"

export interface BlockCollapseState {
  collapsed: boolean
  canToggle: boolean
  toggle: () => void
}

interface UseBlockCollapseOptions {
  kind: MarkdownBlockKind
  hashNamespace?: string
  content: string
  collapsible: boolean
  defaultCollapsed?: boolean
}

export function useBlockCollapse({
  kind,
  hashNamespace = kind,
  content,
  collapsible,
  defaultCollapsed = true,
}: UseBlockCollapseOptions): BlockCollapseState {
  const messageContext = useMarkdownBlockContext()
  const nested = useIsInsideCollapsibleBlock()

  const collapseKey = useMemo(() => {
    if (!messageContext || nested || !collapsible) return null
    return composeBlockCollapseKey(messageContext.messageId, kind, hashMarkdownBlock(content, hashNamespace))
  }, [messageContext, nested, collapsible, kind, hashNamespace, content])

  const persistedOverride = useBlockCollapseStore(collapseKey)

  const collapsed = !collapseKey ? false : (persistedOverride ?? defaultCollapsed)

  const toggle = useCallback(() => {
    if (!collapseKey || !messageContext) return
    setBlockCollapse(collapseKey, messageContext.messageId, kind, !collapsed)
  }, [collapseKey, messageContext, collapsed, kind])

  return {
    collapsed,
    canToggle: Boolean(collapseKey),
    toggle,
  }
}
