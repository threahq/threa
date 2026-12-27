import { useState, useEffect, useCallback, useRef, useId, useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { enqueueOperation } from "@/sync/operation-queue"
import { isPermanentApiError } from "@/api"
import { isPrivacyConfirmationError } from "@/lib/share-privacy-toast"
import { useSharePrivacyConfirm } from "@/hooks/use-share-privacy-confirm"
import { Expand } from "@/components/icons"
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
import { inAppLinkMarksToNodes } from "@/components/editor/in-app-link-marks"
import { keepEmoticonOnEscape } from "@/components/editor/triggers/emoticon-extension"
import { AskOverlay, SendAskRow, SendWarningBadge } from "@/components/composer/send-ask"
import { useEditorSendAsk } from "@/components/composer/use-editor-send-ask"
import type { ComposerSubmitOptions } from "@/components/composer"
import { referenceAudienceTargetFor, useReferenceAudience } from "@/hooks/use-reference-audience"
import { useInputMode } from "@/hooks/use-input-mode"
import { usePaneCovered } from "@/components/panes/pane-host"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { useMessageService } from "@/contexts"
import { messageKeys } from "@/api/messages"
import { serializeToMarkdown, parseMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import type { Editor } from "@tiptap/react"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { unstampedMarkdown } from "@/lib/display-stamps"
import { useStreamFromStore } from "@/stores/stream-store"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useStagedEdit } from "@/hooks/use-staged-edit"
import { useHoldFeedRow } from "@/components/board/feed-row-hold"
import { DiscardEditDialog } from "./discard-edit-dialog"
import { RestoredEditNotice } from "./restored-edit-notice"

const MOD_KEY_NAME = navigator.platform?.toLowerCase().includes("mac") ? "Command" : "Control"

interface MessageEditFormProps {
  messageId: string
  workspaceId: string
  streamId: string
  initialContentJson?: JSONContent
  onSave: () => void
  onCancel: () => void
  onDelete?: () => void
  authorName?: string
}

export function MessageEditForm({
  messageId,
  workspaceId,
  streamId,
  initialContentJson,
  onSave,
  onCancel,
  onDelete,
  authorName,
}: MessageEditFormProps) {
  useHoldFeedRow()
  const queryClient = useQueryClient()
  const messageService = useMessageService()
  const stream = useStreamFromStore(workspaceId, streamId)
  const streamContext = useMentionStreamContext(workspaceId, stream)
  const [isTouch] = useState(useInputMode() === "touch")
  const [initialContent] = useState(() => inAppLinkMarksToNodes(initialContentJson ?? EMPTY_DOC))
  const [initialMarkdown] = useState(() => unstampedMarkdown(initialContent))
  const isUnchanged = () => unstampedMarkdown(contentRef.current) === initialMarkdown
  const stagedEdit = useStagedEdit({
    workspaceId,
    editKey: messageId,
    sealed: stream ? stream.e2eEnabled === true : true,
    isUnchanged,
    close: onCancel,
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
  const { discard: discardEdit, requestClose: requestCancel } = stagedEdit
  const discardRestored = () => {
    setRestored(false)
    stagedEdit.clear()
    setContentJson(initialContent)
  }
  const restoredNotice = restored ? <RestoredEditNotice onDiscard={discardRestored} /> : null
  const [isSaving, setIsSaving] = useState(false)
  const [docEditorOpen, setDocEditorOpen] = useState(false)
  const { sendWarning, audienceByStreamId, awaitSendWarning, sentReferenceKeys } = useReferenceAudience({
    workspaceId,
    target: referenceAudienceTargetFor(streamId, stream),
    content: contentJson,
    previousContent: initialContent,
  })
  const [formatOpen, setFormatOpen] = useState(false)
  const [mobileExpanded, setMobileExpanded] = useState(false)
  const [mobileLinkPopoverOpen, setMobileLinkPopoverOpen] = useState(false)
  const richEditorRef = useRef<RichEditorHandle>(null)
  const mobileActionBarRef = useRef<HTMLDivElement>(null)
  const drawerContentRef = useRef<HTMLDivElement>(null)
  const [mobileToolbarEditor, setMobileToolbarEditor] = useState<Editor | null>(null)
  const instructionsId = useId()
  const covered = usePaneCovered()
  const {
    question,
    submit: submitAsking,
    dismiss: dismissQuestion,
    answerQuestion,
    escapeQuestion,
    takeAlternative,
    labelWithWarning,
    warning,
  } = useEditorSendAsk({
    sendWarning,
    awaitSendWarning,
    content: contentJson,
    editorRef: richEditorRef,
    workspaceId,
    compact: isTouch,
    sentReferenceKeys,
  })

  useEffect(() => {
    if (isTouch) return
    if (covered) return
    if (docEditorOpen || stagedEdit.asking) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (escapeQuestion(e)) return
      e.preventDefault()
      requestCancel()
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [isTouch, covered, docEditorOpen, stagedEdit.asking, escapeQuestion, requestCancel])

  const setRichEditorHandle = useCallback((handle: RichEditorHandle | null) => {
    richEditorRef.current = handle
    const nextEditor = handle?.getEditor() ?? null
    setMobileToolbarEditor((currentEditor) => (currentEditor === nextEditor ? currentEditor : nextEditor))
  }, [])

  const { clear: clearPrivacyBlock, block: blockOnPrivacy } = useSharePrivacyConfirm({
    toastId: `share-privacy-edit-${messageId}`,
    content: contentJson,
    confirmLabel: "Save anyway",
    onConfirm: () => void saveEdit(contentRef.current, true),
  })

  const saveEdit = useCallback(
    async (json: JSONContent, confirmedPrivacyWarning?: boolean): Promise<void> => {
      clearPrivacyBlock()
      setIsSaving(true)
      const clearSubmitted = stagedEdit.beginSave()
      const savedEdit = () => {
        clearSubmitted()
        onSave()
      }
      try {
        await messageService.update(workspaceId, messageId, {
          contentJson: json,
          confirmedPrivacyWarning,
        })
        queryClient.invalidateQueries({ queryKey: messageKeys.versions(workspaceId, messageId) })
        savedEdit()
      } catch (err) {
        if (isPrivacyConfirmationError(err)) {
          blockOnPrivacy(contentRef.current)
          return
        }
        if (isPermanentApiError(err)) {
          toast.error("Couldn't save your edit.")
          return
        }
        await enqueueOperation(workspaceId, "edit_message", {
          messageId,
          contentJson: json,
          confirmedPrivacyWarning,
        })
        savedEdit()
        toast.info("Edit queued — will be saved when back online")
      } finally {
        setIsSaving(false)
      }
    },
    [workspaceId, messageId, stagedEdit, onSave, queryClient, messageService, clearPrivacyBlock, blockOnPrivacy]
  )

  const save = useStableCallback((options?: ComposerSubmitOptions) => {
    const editor = richEditorRef.current?.getEditor()
    if (editor && isDocCreatePending(editor)) return
    setFormatOpen(false)
    setMobileExpanded(false)
    setMobileLinkPopoverOpen(false)
    const content = editor?.commands.commitEmoticon() ? editor.getJSON() : contentRef.current
    void saveEdit(content, options?.confirmedPrivacyWarning)
  })

  const handleSubmit = useCallback(() => {
    if (isSaving) return
    if (!serializeToMarkdown(contentJson).trim()) {
      onDelete?.()
      return
    }
    if (unstampedMarkdown(contentJson) === initialMarkdown) {
      discardEdit()
      return
    }
    void submitAsking(save, "Save")
  }, [isSaving, contentJson, initialMarkdown, discardEdit, onDelete, submitAsking, save])

  const submitDocEditorOnRender = useRef(false)
  useEffect(() => {
    if (!submitDocEditorOnRender.current) return
    submitDocEditorOnRender.current = false
    void submitAsking(save, "Save")
  }, [contentJson, submitAsking, save])

  const handleDocEditorSend = useCallback(
    (markdown: string) => {
      const trimmed = markdown.trim()
      if (!trimmed) {
        setDocEditorOpen(false)
        onDelete?.()
        return
      }
      const content = inAppLinkMarksToNodes(parseMarkdown(trimmed))
      setDocEditorOpen(false)
      if (unstampedMarkdown(content) === initialMarkdown) {
        discardEdit()
        return
      }
      changeContent(content)
      submitDocEditorOnRender.current = true
    },
    [initialMarkdown, discardEdit, onDelete, changeContent]
  )

  const handleDocEditorDismiss = useCallback(
    (markdown: string) => changeContent(inAppLinkMarksToNodes(parseMarkdown(markdown))),
    [changeContent]
  )

  const isEmpty = useMemo(() => !serializeToMarkdown(contentJson).trim(), [contentJson])

  const screenReaderInstructions = useMemo(() => {
    if (isTouch) {
      return isEmpty
        ? `Press ${MOD_KEY_NAME}+Enter to delete. Tab and Shift+Tab indent content. Press Escape to leave the editor.`
        : `Press ${MOD_KEY_NAME}+Enter to save. Tab and Shift+Tab indent content. Press Escape to leave the editor.`
    }

    return isEmpty
      ? "Press Enter to delete. Tab and Shift+Tab indent content. Press Escape to cancel editing."
      : "Press Enter to save. Tab and Shift+Tab indent content. Press Escape to cancel editing."
  }, [isTouch, isEmpty])

  const focusMobileActionBar = useCallback(() => {
    mobileActionBarRef.current?.focus()
  }, [])

  const saveLabel = isSaving ? "Saving..." : "Save"
  const saveBadge = warning ? <SendWarningBadge tone={warning.tone} /> : null
  const askRow = question ? (
    <SendAskRow
      tone={question.tone}
      copy={question.copy}
      compact={isTouch}
      onPrimary={answerQuestion}
      onAlternative={takeAlternative}
      detail={{ workspaceId, lead: question.lead }}
      className="w-full"
    />
  ) : null

  if (isTouch) {
    const trailingContent = (
      <>
        <Button
          type="button"
          variant="ghost"
          aria-label="Cancel edit"
          className="px-2.5 text-xs shrink-0"
          onPointerDown={(e) => e.preventDefault()}
          onClick={requestCancel}
          disabled={isSaving}
        >
          Cancel
        </Button>
        <Button
          type="button"
          aria-label={labelWithWarning(isSaving ? "Saving..." : "Save edit")}
          className="relative px-3 text-xs shrink-0"
          onPointerDown={(e) => e.preventDefault()}
          onClick={handleSubmit}
          disabled={isSaving}
        >
          {saveLabel}
          {saveBadge}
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
            ref={drawerContentRef}
            onEscapeKeyDown={(event) => {
              if (!escapeQuestion(event) && keepEmoticonOnEscape(richEditorRef.current?.getEditor()))
                event.preventDefault()
            }}
            onPointerDownOutside={(e) => {
              if ((e.target as HTMLElement).closest("[data-sonner-toaster]")) e.preventDefault()
            }}
            className={mobileExpanded ? "!h-[100dvh] rounded-t-none" : "max-h-[85dvh]"}
          >
            <DrawerTitle className="sr-only">Edit message</DrawerTitle>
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
                  onSubmit={handleSubmit}
                  onFocus={dismissQuestion}
                  audienceByStreamId={audienceByStreamId}
                  placeholder="Edit message..."
                  ariaLabel="Edit message"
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
              <AskOverlay askRow={askRow}>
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
              </AskOverlay>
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
          onSubmit={handleSubmit}
          onFocus={dismissQuestion}
          audienceByStreamId={audienceByStreamId}
          placeholder="Edit message..."
          ariaLabel="Edit message"
          ariaDescribedBy={instructionsId}
          autoFocus
          memoAnchorStreamId={streamId}
          streamContext={streamContext}
        />
      </div>
      <AskOverlay askRow={askRow} className="mt-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground/70 hidden sm:flex items-center gap-3 mr-auto">
            <span className="flex items-center gap-1.5">
              <kbd className="kbd-hint">Esc</kbd> cancel
            </span>
            <span className="flex items-center gap-1.5">
              <kbd className="kbd-hint">↵</kbd> {isEmpty ? "delete" : "save"}
            </span>
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => setDocEditorOpen(true)}
                disabled={isSaving}
              >
                <Expand className="h-3 w-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">Expand editor</TooltipContent>
          </Tooltip>
          <Button variant="ghost" size="xs" className="px-2 text-xs" onClick={requestCancel} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            size="xs"
            className="relative px-2.5 text-xs"
            aria-label={labelWithWarning(saveLabel)}
            onClick={handleSubmit}
            disabled={isSaving}
          >
            {saveLabel}
            {saveBadge}
          </Button>
        </div>
      </AskOverlay>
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
