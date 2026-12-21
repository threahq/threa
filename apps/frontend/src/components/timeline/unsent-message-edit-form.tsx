import { useState, useEffect, useCallback, useRef, useId, useMemo } from "react"
import { Expand } from "@/components/icons"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import {
  RichEditor,
  EditorToolbar,
  EditorActionBar,
  DocumentEditorModal,
  isDocCreatePending,
} from "@/components/editor"
import type { RichEditorHandle } from "@/components/editor"
import { keepEmoticonOnEscape } from "@/components/editor/triggers/emoticon-extension"
import { useInputMode } from "@/hooks/use-input-mode"
import { usePaneCovered } from "@/components/panes/pane-host"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { usePendingMessages } from "@/contexts"
import { serializeToMarkdown, parseMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import type { Editor } from "@tiptap/react"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { extractEnqueueDirective, offersEnqueue, withEnqueueDirective } from "@/lib/commands"
import { EMPTY_ENQUEUE_ERROR } from "@/components/composer/use-composer-command-send"
import { useStreamCommands } from "@/hooks/use-stream-commands"
import { useStreamFromStore } from "@/stores/stream-store"
import { useStagedEdit } from "@/hooks/use-staged-edit"
import { DiscardEditDialog } from "./discard-edit-dialog"
import { RestoredEditNotice } from "./restored-edit-notice"

const MOD_KEY_NAME = navigator.platform?.toLowerCase().includes("mac") ? "Command" : "Control"

interface UnsentMessageEditFormProps {
  messageId: string
  workspaceId: string
  streamId: string
  initialContentJson?: JSONContent
  onDone: () => void
  authorName?: string
}

export function UnsentMessageEditForm({
  messageId,
  workspaceId,
  streamId,
  initialContentJson,
  onDone,
  authorName,
}: UnsentMessageEditFormProps) {
  const { saveEditedMessage, cancelEditing, deleteMessage, isEditingEnqueued } = usePendingMessages()
  const stream = useStreamFromStore(workspaceId, streamId)
  const streamContext = useMentionStreamContext(workspaceId, stream)
  const streamCommands = useStreamCommands(workspaceId, streamId)
  const enqueueAvailable = offersEnqueue(streamCommands)
  const [isTouch] = useState(useInputMode() === "touch")

  const [initialContent] = useState(() => {
    const content = initialContentJson ?? EMPTY_DOC
    return isEditingEnqueued(messageId) ? withEnqueueDirective(content) : content
  })
  const [initialMarkdown] = useState(() => serializeToMarkdown(initialContent).trim())
  const isUnchanged = () => serializeToMarkdown(contentRef.current).trim() === initialMarkdown
  const stagedEdit = useStagedEdit({
    workspaceId,
    editKey: messageId,
    sealed: stream ? stream.e2eEnabled === true : true,
    isUnchanged,
    close: async () => {
      await cancelEditing(messageId)
      onDone()
    },
  })
  const [staged] = useState(stagedEdit.read)
  const [restored, setRestored] = useState(staged !== null)
  const [contentJson, setContentJson] = useState<JSONContent>(staged ?? initialContent)
  const contentRef = useRef(contentJson)
  contentRef.current = contentJson
  const changeContent = useCallback(
    (content: JSONContent) => {
      setContentJson(content)
      stagedEdit.stage(content)
    },
    [stagedEdit]
  )
  const [isSaving, setIsSaving] = useState(false)
  const [docEditorOpen, setDocEditorOpen] = useState(false)

  const [formatOpen, setFormatOpen] = useState(false)
  const [mobileExpanded, setMobileExpanded] = useState(false)
  const [mobileLinkPopoverOpen, setMobileLinkPopoverOpen] = useState(false)
  const richEditorRef = useRef<RichEditorHandle>(null)
  const mobileActionBarRef = useRef<HTMLDivElement>(null)
  const [mobileToolbarEditor, setMobileToolbarEditor] = useState<Editor | null>(null)
  const instructionsId = useId()
  const covered = usePaneCovered()

  const { discard: discardEdit, requestClose: requestCancel } = stagedEdit
  const discardRestored = () => {
    setRestored(false)
    stagedEdit.clear()
    setContentJson(initialContent)
  }
  const restoredNotice = restored ? <RestoredEditNotice onDiscard={discardRestored} /> : null

  useEffect(() => {
    if (isTouch || covered || docEditorOpen || stagedEdit.asking) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        requestCancel()
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isTouch, covered, docEditorOpen, stagedEdit.asking, requestCancel])

  const setRichEditorHandle = useCallback((handle: RichEditorHandle | null) => {
    richEditorRef.current = handle
    const nextEditor = handle?.getEditor() ?? null
    setMobileToolbarEditor((currentEditor) => (currentEditor === nextEditor ? currentEditor : nextEditor))
  }, [])

  const saveEdit = useCallback(
    async (edited: JSONContent) => {
      const directive = extractEnqueueDirective(edited, { typed: enqueueAvailable })
      if (directive?.kind === "empty-enqueue") {
        toast.error(EMPTY_ENQUEUE_ERROR)
        return
      }
      setIsSaving(true)
      const clearSubmitted = stagedEdit.beginSave()
      try {
        await saveEditedMessage(messageId, directive?.content ?? edited, { enqueue: directive !== null })
        clearSubmitted()
        onDone()
      } finally {
        setIsSaving(false)
      }
    },
    [enqueueAvailable, messageId, saveEditedMessage, onDone, stagedEdit]
  )

  const handleSave = useCallback(async () => {
    const editor = richEditorRef.current?.getEditor()
    if (editor && isDocCreatePending(editor)) return
    const contentMarkdown = serializeToMarkdown(contentJson).trim()
    if (!contentMarkdown || contentMarkdown === initialMarkdown) {
      await discardEdit()
      return
    }
    await saveEdit(editor?.commands.commitEmoticon() ? editor.getJSON() : contentJson)
  }, [contentJson, initialMarkdown, saveEdit, discardEdit])

  const handleDelete = useCallback(async () => {
    await deleteMessage(workspaceId, messageId)
    onDone()
  }, [workspaceId, messageId, deleteMessage, onDone])

  const handleDocEditorSend = useCallback(
    async (markdown: string) => {
      const trimmed = markdown.trim()
      if (!trimmed) return
      if (trimmed === initialMarkdown) {
        setDocEditorOpen(false)
        await discardEdit()
        return
      }
      setDocEditorOpen(false)
      await saveEdit(parseMarkdown(trimmed))
    },
    [initialMarkdown, saveEdit, discardEdit]
  )

  const handleDocEditorDismiss = useCallback(
    (markdown: string) => changeContent(parseMarkdown(markdown)),
    [changeContent]
  )

  const screenReaderInstructions = useMemo(() => {
    if (isTouch) {
      return `Press ${MOD_KEY_NAME}+Enter to save. Tab and Shift+Tab indent content. Press Escape to leave the editor.`
    }
    return "Press Enter to save. Tab and Shift+Tab indent content. Press Escape to cancel editing."
  }, [isTouch])

  const focusMobileActionBar = useCallback(() => {
    mobileActionBarRef.current?.focus()
  }, [])

  if (isTouch) {
    const trailingContent = (
      <>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 px-2.5 text-xs text-destructive shrink-0"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleDelete}
          disabled={isSaving}
        >
          Delete
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 px-2.5 text-xs shrink-0"
          onPointerDown={(e) => e.preventDefault()}
          onClick={requestCancel}
          disabled={isSaving}
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-8 px-3 text-xs shrink-0"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleSave}
          disabled={isSaving}
        >
          {isSaving ? "Saving..." : "Save"}
        </Button>
      </>
    )

    return (
      <>
        <Drawer
          open
          handleOnly={!isUnchanged()}
          onOpenChange={(open) => {
            if (!open) setTimeout(requestCancel, 300)
          }}
        >
          <DrawerContent
            className={mobileExpanded ? "!h-[100dvh] rounded-t-none" : "max-h-[85dvh]"}
            onEscapeKeyDown={(event) => {
              if (keepEmoticonOnEscape(richEditorRef.current?.getEditor())) event.preventDefault()
            }}
          >
            <DrawerTitle className="sr-only">Edit unsent message</DrawerTitle>
            <p id={instructionsId} className="sr-only">
              {screenReaderInstructions}
            </p>

            <div className="flex flex-col flex-1 min-h-0 px-4 pt-1">
              {authorName && <p className="text-[13px] font-semibold text-muted-foreground mb-1">{authorName}</p>}
              {restoredNotice}

              <div
                data-inline-edit
                className="flex-1 min-h-0 overflow-y-auto [&_.tiptap]:!pt-0 [&_.tiptap_p]:!leading-relaxed [&_.tiptap]:max-h-none [&_.tiptap]:min-h-full"
              >
                <RichEditor
                  ref={setRichEditorHandle}
                  value={contentJson}
                  onChange={changeContent}
                  onSubmit={handleSave}
                  placeholder="Edit message..."
                  ariaLabel="Edit unsent message"
                  ariaDescribedBy={instructionsId}
                  messageSendMode="cmdEnter"
                  autoFocus
                  disableSelectionToolbar
                  blurOnEscape
                  onEscapeBlur={focusMobileActionBar}
                  memoAnchorStreamId={streamId}
                  streamContext={streamContext}
                />
              </div>
            </div>

            <div
              ref={mobileActionBarRef}
              className="px-4 pb-[max(8px,env(safe-area-inset-bottom))]"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
            >
              <EditorActionBar
                editorHandle={richEditorRef.current}
                disabled={isSaving}
                formatOpen={formatOpen}
                onFormatOpenChange={setFormatOpen}
                mobileExpanded={mobileExpanded}
                onMobileExpandedChange={setMobileExpanded}
                showAttach={false}
                trailingContent={trailingContent}
              />
              {formatOpen && (
                <EditorToolbar
                  editor={mobileToolbarEditor}
                  isVisible
                  inline
                  inlinePosition="below"
                  linkPopoverOpen={mobileLinkPopoverOpen}
                  onLinkPopoverOpenChange={setMobileLinkPopoverOpen}
                  showSpecialInputControls
                />
              )}
            </div>
          </DrawerContent>
        </Drawer>
        <DiscardEditDialog {...stagedEdit.discardDialog} />
      </>
    )
  }

  return (
    <>
      <p id={instructionsId} className="sr-only">
        {screenReaderInstructions}
      </p>
      {restoredNotice}
      <div data-inline-edit className="[&_.tiptap]:!pt-0 [&_.tiptap_p]:!leading-relaxed">
        <RichEditor
          ref={richEditorRef}
          value={contentJson}
          onChange={changeContent}
          onSubmit={handleSave}
          placeholder="Edit message..."
          ariaLabel="Edit unsent message"
          ariaDescribedBy={instructionsId}
          autoFocus
          memoAnchorStreamId={streamId}
          streamContext={streamContext}
        />
      </div>
      <div className="flex items-center gap-1.5 mt-1">
        <span className="text-[11px] text-muted-foreground/70 hidden sm:flex items-center gap-3 mr-auto">
          <span className="flex items-center gap-1.5">
            <kbd className="kbd-hint">Esc</kbd> cancel
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="kbd-hint">↵</kbd> save
          </span>
        </span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => setDocEditorOpen(true)}
              disabled={isSaving}
            >
              <Expand className="h-3 w-3" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">Expand editor</TooltipContent>
        </Tooltip>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs text-destructive"
          onClick={handleDelete}
          disabled={isSaving}
        >
          Delete
        </Button>
        <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={requestCancel} disabled={isSaving}>
          Cancel
        </Button>
        <Button size="sm" className="h-6 px-2.5 text-xs" onClick={handleSave} disabled={isSaving}>
          {isSaving ? "Saving..." : "Save"}
        </Button>
      </div>
      <DocumentEditorModal
        open={docEditorOpen}
        onOpenChange={setDocEditorOpen}
        initialContent={serializeToMarkdown(contentJson)}
        onSend={handleDocEditorSend}
        onDismiss={handleDocEditorDismiss}
        streamName="edit"
        streamContext={streamContext}
      />
      <DiscardEditDialog {...stagedEdit.discardDialog} />
    </>
  )
}
