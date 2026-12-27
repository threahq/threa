import { useCallback, useEffect, useSyncExternalStore } from "react"
import type { Editor } from "@tiptap/react"
import type * as Y from "yjs"
import { Redo2, Undo2 } from "@/components/icons"
import { canStepDocHistory, stepDocHistory, type HistoryDirection } from "@/components/editor/doc-history-extension"
import { ToolbarButton } from "@/components/editor/editor-toolbar"
import { Separator } from "@/components/ui/separator"
import { useCurrentPane } from "@/contexts"
import { formatKeyBinding, matchesKeyBinding } from "@/lib/keyboard-shortcuts"

const BUTTONS = [
  { direction: "undo", label: "Undo", icon: Undo2, binding: "mod+z" },
  { direction: "redo", label: "Redo", icon: Redo2, binding: "mod+shift+z" },
] as const

const BINDINGS: { direction: HistoryDirection; binding: string }[] = [
  ...BUTTONS,
  { direction: "redo", binding: "mod+y" },
]

const KEEPS_ITS_KEYS =
  "input, textarea, select, [contenteditable='true'], [role='dialog'], [role='alertdialog'], [role='menu']"

interface DocHistoryButtonsProps {
  editor: Editor | null
  ydoc: Y.Doc
  docId: string
  touch: boolean
}

export function DocHistoryButtons({ editor, ydoc, docId, touch }: DocHistoryButtonsProps) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      ydoc.on("afterTransaction", onChange)
      return () => ydoc.off("afterTransaction", onChange)
    },
    [ydoc]
  )
  const canStep = (direction: HistoryDirection) => editor !== null && canStepDocHistory(editor, direction)
  const available = {
    undo: useSyncExternalStore(subscribe, () => canStep("undo")),
    redo: useSyncExternalStore(subscribe, () => canStep("redo")),
  }

  const currentPane = useCurrentPane()
  const isCurrentPane = currentPane === null || currentPane === docId
  useEffect(() => {
    if (!editor || !isCurrentPane) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.target instanceof Element && event.target.closest(KEEPS_ITS_KEYS))) return
      const match = BINDINGS.find(({ binding }) => matchesKeyBinding(event, binding))
      if (match && stepDocHistory(editor, match.direction)) event.preventDefault()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [editor, isCurrentPane])

  if (!editor) return null
  return (
    <>
      <Separator orientation="vertical" className="mx-1 h-6 shrink-0" />
      {BUTTONS.map(({ direction, label, icon, binding }) => (
        <ToolbarButton
          key={direction}
          onAction={() => stepDocHistory(editor, direction)}
          icon={icon}
          label={label}
          shortcut={formatKeyBinding(binding)}
          roomy={touch}
          showTooltip={!touch}
          keyboardAccessible
          unavailable={!available[direction]}
        />
      ))}
    </>
  )
}
