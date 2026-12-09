import type { JSONContent } from "@threahq/types"

export interface ExternalContentEditor {
  isFocused: boolean
  commands: {
    setContent: (content: JSONContent) => void
    focus: (position?: "end") => void
  }
}

export function applyExternalEditorContent(
  editor: ExternalContentEditor,
  editableValue: JSONContent,
  isInternalUpdate: { current: boolean }
): boolean {
  const hadFocus = editor.isFocused
  let applied = false
  isInternalUpdate.current = true
  try {
    editor.commands.setContent(editableValue)
    applied = true
  } catch (err) {
    console.error("Editor failed to apply external content", err)
  } finally {
    isInternalUpdate.current = false
  }

  if (applied && hadFocus) {
    editor.commands.focus("end")
  }

  return applied
}
