import { matchesKeyBinding } from "@/lib/keyboard-shortcuts"

export function isClearInboxShortcutEvent(event: KeyboardEvent, binding: string | null | undefined): boolean {
  if (!binding) return false
  if (event.repeat || event.defaultPrevented || event.isComposing) return false
  const target = event.target as HTMLElement | null
  const isEditable =
    target?.tagName === "INPUT" ||
    target?.tagName === "TEXTAREA" ||
    target?.tagName === "SELECT" ||
    !!target?.isContentEditable
  if (isEditable) return false
  if (target?.closest('[role="dialog"],[role="alertdialog"],[role="menu"]')) return false
  return matchesKeyBinding(event, binding)
}

export function resolveClearInboxTargetStreamId(params: {
  hoveredStreamId: string | null
  activeStreamId: string | null | undefined
  isInInbox: (streamId: string) => boolean
}): string | null {
  const { hoveredStreamId, activeStreamId, isInInbox } = params
  if (hoveredStreamId && isInInbox(hoveredStreamId)) return hoveredStreamId
  if (activeStreamId && isInInbox(activeStreamId)) return activeStreamId
  return null
}
