import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react"
import { createPortal } from "react-dom"
import type { Editor } from "@tiptap/react"
import { AttachmentPicker } from "./attachment-picker"
import {
  buildAttachmentPickerOptions,
  filterAttachmentPickerOptions,
  type AttachmentPickerOption,
} from "./attachment-picker-options"
import type { SuggestionListRef } from "./suggestion-list"
import type { PendingAttachment } from "@/hooks/use-attachments"
import type { AttachmentReferenceAttrs } from "../attachment-reference-extension"
import { composerPillDragNode, createComposerPillInsertTransaction } from "../composer-pill-drag-extension"

interface AttachmentPickerState {
  anchorPos: number
  query: string
}

function posClientRect(editor: Editor | null, pos: number): DOMRect | null {
  if (!editor || editor.isDestroyed) return null
  try {
    const coords = editor.view.coordsAtPos(pos)
    return new DOMRect(coords.left, coords.top, 0, coords.bottom - coords.top)
  } catch {
    return null
  }
}

export function insertAttachmentReferenceAt(editor: Editor, attrs: AttachmentReferenceAttrs, pos: number): boolean {
  const node = composerPillDragNode(editor.state, { kind: "tray", attachmentId: attrs.id, attrs })
  if (!node) return false
  const tr = createComposerPillInsertTransaction(editor.state, node, pos)
  if (!tr) return false
  editor.view.dispatch(tr)
  editor.commands.focus()
  return true
}

export function attachmentReferenceAttrs(attachment: PendingAttachment, imageIndex: number | null) {
  return {
    id: attachment.id,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
    status: "uploaded" as const,
    imageIndex,
    error: null,
  }
}

export interface UseAttachmentPickerResult {
  openAttachmentPicker: () => void
  renderAttachmentPicker: () => React.ReactNode
  handleAttachmentPickerKeyDown: (event: KeyboardEvent) => boolean
  isAttachmentPickerOpen: boolean
}

export function useAttachmentPicker(
  editorRef: RefObject<Editor | null>,
  {
    attachments,
    onRequestUpload,
  }: {
    attachments: readonly PendingAttachment[]
    onRequestUpload?: (anchorPos: number) => void
  }
): UseAttachmentPickerResult {
  const [state, setState] = useState<AttachmentPickerState | null>(null)
  const stateRef = useRef<AttachmentPickerState | null>(null)
  stateRef.current = state
  const listRef = useRef<SuggestionListRef>(null)
  const onRequestUploadRef = useRef(onRequestUpload)
  onRequestUploadRef.current = onRequestUpload
  const isOpen = state !== null

  const openAttachmentPicker = useCallback(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed) return
    setState({ anchorPos: editor.state.selection.from, query: "" })
  }, [editorRef])

  const select = useCallback(
    (option: AttachmentPickerOption) => {
      const editor = editorRef.current
      const current = stateRef.current
      if (!editor || editor.isDestroyed || !current) return
      setState(null)

      const caret = editor.state.selection.from
      const from = Math.min(current.anchorPos, caret)
      const to = Math.max(current.anchorPos, caret)
      if (to > from) editor.chain().focus().deleteRange({ from, to }).run()

      if (option.kind === "upload") {
        onRequestUploadRef.current?.(from)
        return
      }
      insertAttachmentReferenceAt(editor, attachmentReferenceAttrs(option.attachment, option.imageIndex), from)
    },
    [editorRef]
  )

  useEffect(() => {
    const editor = editorRef.current
    if (!editor || editor.isDestroyed || !isOpen) return
    const sync = () => {
      const ed = editorRef.current
      const current = stateRef.current
      if (!ed || ed.isDestroyed || !current) return
      const caret = ed.state.selection.from
      if (caret < current.anchorPos || caret > ed.state.doc.content.size) {
        setState(null)
        return
      }
      const text = ed.state.doc.textBetween(current.anchorPos, caret, "\n", "")
      if (text.includes("\n")) {
        setState(null)
        return
      }
      if (text !== current.query) setState({ ...current, query: text })
    }
    editor.on("update", sync)
    editor.on("selectionUpdate", sync)
    return () => {
      editor.off("update", sync)
      editor.off("selectionUpdate", sync)
    }
  }, [isOpen, editorRef])

  useEffect(() => {
    if (!isOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[role="listbox"]')) return
      setState(null)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => document.removeEventListener("pointerdown", onPointerDown, true)
  }, [isOpen])

  const handleAttachmentPickerKeyDown = useCallback((event: KeyboardEvent): boolean => {
    if (!stateRef.current) return false
    if (event.key === "Escape") {
      setState(null)
      return true
    }
    return listRef.current?.onKeyDown(event) ?? false
  }, [])

  const trayOptions = useMemo(() => buildAttachmentPickerOptions(attachments), [attachments])
  const items = useMemo(
    () => (state ? filterAttachmentPickerOptions(trayOptions, state.query, !!onRequestUpload) : []),
    [state, trayOptions, onRequestUpload]
  )

  const renderAttachmentPicker = useCallback(() => {
    if (!state) return null
    return createPortal(
      <AttachmentPicker
        ref={listRef}
        items={items}
        clientRect={() => posClientRect(editorRef.current, state.anchorPos)}
        command={select}
        query={state.query}
      />,
      document.body
    )
  }, [state, items, select, editorRef])

  return { openAttachmentPicker, renderAttachmentPicker, handleAttachmentPickerKeyDown, isAttachmentPickerOpen: isOpen }
}
