import { useCallback } from "react"
import { setLinkPreviewExpand, useLinkPreviewExpandStore } from "@/lib/markdown/collapse-cache"

export interface LinkPreviewCollapseState {
  expanded: boolean
  canToggle: boolean
  toggle: () => void
}

export function useLinkPreviewCollapse(messageId: string | undefined, previewId: string): LinkPreviewCollapseState {
  const id = messageId ? `${messageId}:${previewId}` : null

  const persistedOverride = useLinkPreviewExpandStore(id)

  const expanded = persistedOverride ?? false

  const toggle = useCallback(() => {
    if (!id || !messageId) return
    setLinkPreviewExpand(id, messageId, previewId, !expanded)
  }, [id, messageId, previewId, expanded])

  return {
    expanded,
    canToggle: Boolean(id),
    toggle,
  }
}

export interface LinkPreviewOpenState {
  open: boolean
  toggle: () => void
}

export function useLinkPreviewOpen(messageId: string, previewId: string, defaultOpen: boolean): LinkPreviewOpenState {
  const id = `${messageId}:${previewId}:open`
  const open = useLinkPreviewExpandStore(id) ?? defaultOpen

  const toggle = useCallback(() => {
    setLinkPreviewExpand(id, messageId, previewId, !open)
  }, [id, messageId, previewId, open])

  return { open, toggle }
}
