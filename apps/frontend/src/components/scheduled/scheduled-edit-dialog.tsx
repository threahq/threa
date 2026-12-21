import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { LoaderCircle, Send, Trash2 } from "@/components/icons"
import type { Editor } from "@tiptap/react"
import { DEFAULT_USER_PREFERENCES, type JSONContent, type ScheduledMessageView } from "@threahq/types"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { Button } from "@/components/ui/button"
import { RichEditor, EditorActionBar, EditorToolbar } from "@/components/editor"
import type { RichEditorHandle } from "@/components/editor"
import { handleMobileInlineAttachmentPicker } from "@/components/editor/mobile-inline-attachment-picker"
import { openFilesFor } from "@/lib/uploads/file-handles"
import { keepEmoticonOnEscape } from "@/components/editor/triggers/emoticon-extension"
import { PendingAttachments } from "@/components/timeline/pending-attachments"
import { countAttachmentReferences } from "@/components/editor/attachment-reference-counts"
import { DateTimeField } from "@/components/forms/date-time-field"
import { parseLocalDateTime, toDateInputValue, toTimeInputValue } from "@/lib/dates"
import { useIsMobile } from "@/hooks/use-mobile"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useInputMode } from "@/hooks/use-input-mode"
import {
  useUpdateScheduled,
  useLockScheduledForEdit,
  useReleaseScheduledEditLock,
  useSendScheduledNow,
  useCancelScheduled,
  isLocalScheduledId,
} from "@/hooks"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { useAttachments } from "@/hooks/use-attachments"
import { usePreferences } from "@/contexts"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { materializePendingAttachmentReferences } from "@/components/timeline/message-input"
import { toast } from "sonner"
import { useSharePrivacyConfirm } from "@/hooks/use-share-privacy-confirm"
import { isPrivacyConfirmationError } from "@/lib/share-privacy-toast"
import { collectAttachmentReferenceIds } from "@threahq/prosemirror"
import { EMPTY_DOC, ensureTrailingParagraph } from "@/lib/prosemirror-utils"
import { AskOverlay, SendAskRow, SendWarningBadge } from "@/components/composer/send-ask"
import { useEditorSendAsk, type SendButtonWarning } from "@/components/composer/use-editor-send-ask"
import type { ComposerSubmitOptions } from "@/components/composer"
import type { SendVerb } from "@/lib/reference-audience"
import { referenceAudienceTargetFor, useReferenceAudience } from "@/hooks/use-reference-audience"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useStagedEdit } from "@/hooks/use-staged-edit"
import { serializeToMarkdown } from "@threahq/prosemirror"
import { DiscardEditDialog } from "@/components/timeline/discard-edit-dialog"
import { RestoredEditNotice } from "@/components/timeline/restored-edit-notice"

interface ScheduledEditDialogProps {
  workspaceId: string
  scheduled: ScheduledMessageView | null
  onClose: () => void
}

export function ScheduledEditDialog({ workspaceId, scheduled, onClose }: ScheduledEditDialogProps) {
  const isMobile = useIsMobile()
  const isMobileOrCoarse = useIsMobileOrCoarse()
  const { preferences } = usePreferences()
  const disableSelectionToolbar = useInputMode() === "touch"
  const updateMutation = useUpdateScheduled(workspaceId)
  const lockMutation = useLockScheduledForEdit(workspaceId)
  const releaseLockMutation = useReleaseScheduledEditLock(workspaceId)
  const sendNowMutation = useSendScheduledNow(workspaceId)
  const cancelMutation = useCancelScheduled(workspaceId)

  const [contentJson, setContentJson] = useState<JSONContent>(EMPTY_DOC)
  const [restored, setRestored] = useState(false)
  const [sendDate, setSendDate] = useState<string>("")
  const [sendTime, setSendTime] = useState<string>("")
  const [error, setError] = useState<string | null>(null)
  const [formatOpen, setFormatOpen] = useState(false)
  const [linkPopoverOpen, setLinkPopoverOpen] = useState(false)
  const [mobileExpanded, setMobileExpanded] = useState(false)
  const [toolbarEditor, setToolbarEditor] = useState<Editor | null>(null)
  const editorRef = useRef<RichEditorHandle | null>(null)

  const idbStreams = useWorkspaceStreams(workspaceId)
  const destinationStream = useMemo(
    () => (scheduled?.streamId ? idbStreams.find((s) => s.id === scheduled.streamId) : undefined),
    [idbStreams, scheduled?.streamId]
  )
  const streamContext = useMentionStreamContext(workspaceId, destinationStream)
  const scheduledAt = scheduled ? new Date(scheduled.scheduledFor) : null
  const isUnchanged = () =>
    serializeToMarkdown(contentJson).trim() === serializeToMarkdown(scheduled?.contentJson || EMPTY_DOC).trim() &&
    (!scheduledAt || (sendDate === toDateInputValue(scheduledAt) && sendTime === toTimeInputValue(scheduledAt)))
  const stagedEdit = useStagedEdit({
    workspaceId,
    editKey: `scheduled:${scheduled?.id ?? ""}`,
    sealed: destinationStream ? destinationStream.e2eEnabled === true : true,
    isUnchanged,
    close: () => handleClose(),
  })
  const changeContent = useCallback(
    (content: JSONContent) => {
      setContentJson(content)
      if (scheduled) stagedEdit.stage(content)
    },
    [scheduled, stagedEdit]
  )
  const { sendWarning, audienceByStreamId, awaitSendWarning, sentReferenceKeys } = useReferenceAudience({
    workspaceId,
    target: scheduled ? referenceAudienceTargetFor(scheduled.streamId, destinationStream) : null,
    content: contentJson,
    previousContent: scheduled?.contentJson,
  })
  const {
    question,
    submit: submitAsking,
    dismiss: dismissQuestion,
    cancel: cancelQuestion,
    answerQuestion,
    escapeQuestion,
    takeAlternative,
    warning,
  } = useEditorSendAsk({
    sendWarning,
    awaitSendWarning,
    content: contentJson,
    editorRef,
    workspaceId,
    compact: isMobile,
    sentReferenceKeys,
  })
  const attachmentsHook = useAttachments(workspaceId)

  const open = scheduled !== null
  const isLocalRow = scheduled ? isLocalScheduledId(scheduled.id) : false

  const [expectedVersion, setExpectedVersion] = useState<number | null>(null)

  const previousIdRef = useRef<string | null>(null)
  useEffect(() => {
    const id = scheduled?.id ?? null
    if (previousIdRef.current === id) return
    previousIdRef.current = id

    if (!scheduled) {
      setContentJson(EMPTY_DOC)
      setRestored(false)
      setSendDate("")
      setSendTime("")
      setError(null)
      setFormatOpen(false)
      setMobileExpanded(false)
      setExpectedVersion(null)
      attachmentsHook.clear()
      return
    }

    const at = new Date(scheduled.scheduledFor)
    const staged = stagedEdit.read()
    setRestored(staged !== null)
    setContentJson(ensureTrailingParagraph(staged ?? (scheduled.contentJson || EMPTY_DOC)))
    setSendDate(toDateInputValue(at))
    setSendTime(toTimeInputValue(at))
    setError(null)
    setFormatOpen(false)
    setMobileExpanded(false)
    setExpectedVersion(scheduled.version ?? null)
    attachmentsHook.clear()

    if (!isLocalScheduledId(scheduled.id)) {
      lockMutation
        .mutateAsync(scheduled.id)
        .then((res) => {
          setExpectedVersion(res.scheduled.version)
        })
        .catch(() => {})
    }
  }, [scheduled, attachmentsHook, lockMutation, stagedEdit])

  const handleClose = useCallback(() => {
    if (scheduled && !isLocalScheduledId(scheduled.id) && scheduled.status === "pending") {
      releaseLockMutation.mutate(scheduled.id)
    }
    onClose()
  }, [scheduled, releaseLockMutation, onClose])

  const discardRestored = () => {
    setRestored(false)
    stagedEdit.clear()
    setContentJson(ensureTrailingParagraph(scheduled?.contentJson || EMPTY_DOC))
  }
  const restoredNotice = restored ? <RestoredEditNotice onDiscard={discardRestored} /> : null

  const sendAtDate = useMemo(() => parseLocalDateTime(sendDate, sendTime), [sendDate, sendTime])

  const isPending = scheduled?.status === "pending"
  const isFailed = scheduled?.status === "failed"

  const [now, setNow] = useState<number>(() => Date.now())
  useEffect(() => {
    if (!open) return
    const handle = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(handle)
  }, [open])

  const isPast = useMemo(() => {
    if (!sendAtDate) return false
    return sendAtDate.getTime() <= now
  }, [sendAtDate, now])

  const setRichEditorHandle = useCallback((handle: RichEditorHandle | null) => {
    editorRef.current = handle
    const next = handle?.getEditor() ?? null
    setToolbarEditor((cur) => (cur === next ? cur : next))
  }, [])

  const handleFileInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      handleMobileInlineAttachmentPicker({
        event,
        isMobile,
        inlineEnabled: preferences?.mobileInlineAttachments ?? DEFAULT_USER_PREFERENCES.mobileInlineAttachments,
        insertFiles: (files) => editorRef.current?.insertFiles(files) ?? false,
        fallback: attachmentsHook.handleFileSelect,
      })
    },
    [attachmentsHook.handleFileSelect, isMobile, preferences?.mobileInlineAttachments]
  )

  const openFiles = () =>
    openFilesFor(attachmentsHook.fileInputRef.current, {
      onChange: handleFileInputChange,
      preferInput: isMobileOrCoarse,
    })

  const collectEditorContent = useCallback(() => {
    const editor = editorRef.current?.getEditor()
    editor?.commands.commitEmoticon()
    const liveJson = (editor?.getJSON() as JSONContent | undefined) ?? contentJson
    const materialized = materializePendingAttachmentReferences(
      liveJson,
      attachmentsHook.getPendingAttachmentsSnapshot()
    )
    return { contentJson: materialized, attachmentIds: collectAttachmentReferenceIds(materialized) }
  }, [contentJson, attachmentsHook])

  const busy = updateMutation.isPending || sendNowMutation.isPending || cancelMutation.isPending

  const [blockedSendNow, setBlockedSendNow] = useState(false)
  const { block: blockOnPrivacy, clear: clearPrivacyBlock } = useSharePrivacyConfirm({
    toastId: `share-privacy-scheduled-${scheduled?.id ?? ""}`,
    content: contentJson,
    confirmLabel: isPast || blockedSendNow ? "Send anyway" : "Save anyway",
    onConfirm: () => void persist(blockedSendNow, true),
  })

  const persist = useCallback(
    async (sendNow: boolean, confirmedPrivacyWarning?: boolean) => {
      if (!scheduled || !sendAtDate || expectedVersion === null || busy) return
      if (isLocalRow) {
        toast.info("Scheduling… try again in a moment")
        return
      }
      clearPrivacyBlock()
      const clearSubmitted = stagedEdit.beginSave()
      try {
        const { contentJson: materialized, attachmentIds } = collectEditorContent()
        const saved = await updateMutation.mutateAsync({
          id: scheduled.id,
          input: {
            contentJson: materialized,
            scheduledFor: sendAtDate.toISOString(),
            attachmentIds,
            expectedVersion,
            confirmedPrivacyWarning,
          },
        })
        if (sendNow && saved.status !== "sent") {
          await sendNowMutation.mutateAsync(scheduled.id)
        }
        clearSubmitted()
        handleClose()
      } catch (err: unknown) {
        if (isPrivacyConfirmationError(err)) {
          setBlockedSendNow(sendNow)
          blockOnPrivacy((editorRef.current?.getEditor()?.getJSON() as JSONContent | undefined) ?? contentJson)
          return
        }
        const isStaleVersion =
          err && typeof err === "object" && "code" in err && err.code === "SCHEDULED_MESSAGE_STALE_VERSION"
        if (isStaleVersion) {
          toast.error(
            JSON.stringify(stagedEdit.read()) !== JSON.stringify(contentJson)
              ? "This message was edited elsewhere."
              : "This message was edited elsewhere. Your text is kept, open it again to review it."
          )
          handleClose()
          return
        }
        const fallback = sendNow ? "Could not send" : "Could not save"
        setError(err instanceof Error ? err.message : fallback)
      }
    },
    [
      scheduled,
      sendAtDate,
      expectedVersion,
      busy,
      isLocalRow,
      updateMutation,
      sendNowMutation,
      handleClose,
      collectEditorContent,
      contentJson,
      clearPrivacyBlock,
      blockOnPrivacy,
      stagedEdit,
    ]
  )
  const save = useStableCallback((options?: ComposerSubmitOptions) => {
    void persist(false, options?.confirmedPrivacyWarning)
  })
  const sendNow = useStableCallback((options?: ComposerSubmitOptions) => {
    void persist(true, options?.confirmedPrivacyWarning)
  })
  const saveVerb: SendVerb = isPast ? "Send" : "Save"
  const handleSave = useCallback(() => {
    if (!busy) void submitAsking(save, saveVerb)
  }, [busy, submitAsking, save, saveVerb])
  const handleSendNow = useCallback(() => {
    if (!busy) void submitAsking(sendNow, "Send")
  }, [busy, submitAsking, sendNow])

  useEffect(() => {
    cancelQuestion(isPast ? "Save" : "Send")
  }, [isPast, cancelQuestion])

  const handleDelete = useCallback(async () => {
    if (!scheduled) return
    try {
      await cancelMutation.mutateAsync(scheduled.id)
      stagedEdit.clear()
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Could not delete"
      toast.error(message)
    }
    handleClose()
  }, [scheduled, cancelMutation, handleClose, stagedEdit])

  const isSaving = updateMutation.isPending

  const description = (() => {
    if (isLocalRow) return "Saving to the server… you can edit once the schedule lands."
    if (isPast) return "Send time has passed — Save sends immediately with your edits."
    return null
  })()

  const deleteLabel = isFailed ? "Remove" : "Cancel"
  const title = isPast ? "Send scheduled message" : "Edit scheduled message"

  const attachmentReferenceCounts = useMemo(() => countAttachmentReferences(contentJson), [contentJson])
  const handleRemoveAttachment = useCallback(
    (id: string) => {
      editorRef.current?.removeAttachmentReferences(id)
      attachmentsHook.removeAttachment(id)
    },
    [attachmentsHook]
  )

  const editorElement = (
    <RichEditor
      ref={setRichEditorHandle}
      value={contentJson}
      onChange={changeContent}
      onSubmit={handleSave}
      onFocus={dismissQuestion}
      audienceByStreamId={audienceByStreamId}
      onFileUpload={attachmentsHook.uploadFile}
      imageCount={attachmentsHook.imageCount}
      placeholder="Edit message…"
      ariaLabel="Edit scheduled message"
      messageSendMode="cmdEnter"
      disabled={isSaving}
      autoFocus
      disableSelectionToolbar={disableSelectionToolbar}
      blurOnEscape
      scopeId={scheduled?.id}
      memoAnchorStreamId={scheduled?.streamId}
      streamContext={streamContext}
      staticToolbarOpen={!isMobile && formatOpen}
      belowToolbarContent={
        attachmentsHook.pendingAttachments.length > 0 ? (
          <div className="border-b border-border/50 p-3 [&>div]:mb-0">
            <PendingAttachments
              attachments={attachmentsHook.pendingAttachments}
              onRemove={handleRemoveAttachment}
              workspaceId={workspaceId}
              referenceCounts={attachmentReferenceCounts}
            />
          </div>
        ) : null
      }
    />
  )

  const fileInput = (
    <input
      ref={attachmentsHook.fileInputRef}
      type="file"
      multiple
      className="hidden"
      onChange={handleFileInputChange}
      disabled={isSaving}
    />
  )

  const canSubmit = !isLocalRow && sendAtDate !== null
  const trailingActions = (
    <ScheduledEditActions
      isPending={isPending}
      isPast={isPast}
      compact={isMobile}
      canSubmit={canSubmit}
      busy={busy}
      isSaving={isSaving}
      saveLabel={saveVerb}
      deleteLabel={deleteLabel}
      onDelete={handleDelete}
      onSendNow={handleSendNow}
      onSave={handleSave}
      saveWarning={warning}
    />
  )
  const askRow = question ? (
    <SendAskRow
      tone={question.tone}
      copy={question.copy}
      compact={isMobile}
      onPrimary={answerQuestion}
      onAlternative={takeAlternative}
      detail={{ workspaceId, lead: question.lead }}
      className="w-full"
    />
  ) : null

  const handleEscapeKeyDown = (event: KeyboardEvent) => {
    if (!escapeQuestion(event) && keepEmoticonOnEscape(editorRef.current?.getEditor())) event.preventDefault()
  }

  if (isMobile) {
    return (
      <>
        <DiscardEditDialog {...stagedEdit.discardDialog} />
        <Drawer
          open={open}
          handleOnly={!isUnchanged()}
          onOpenChange={(next) => {
            if (!next) stagedEdit.requestClose()
          }}
        >
          <DrawerContent
            onEscapeKeyDown={handleEscapeKeyDown}
            className={mobileExpanded ? "!h-[100dvh] rounded-t-none" : "min-h-[75dvh] max-h-[85dvh]"}
          >
            <DrawerTitle className="sr-only">{title}</DrawerTitle>

            <div className="flex flex-col flex-1 min-h-0 px-4 pt-5 gap-4">
              <div>
                <p className="text-base font-semibold">{title}</p>
                {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
              </div>

              <DateTimeField
                date={sendDate}
                time={sendTime}
                onDateChange={setSendDate}
                onTimeChange={setSendTime}
                disabled={isSaving}
                density="compact"
              />

              {restoredNotice}
              <div
                data-inline-edit
                className="flex-1 min-h-0 overflow-y-auto rounded-surface border border-input bg-card focus-within:border-ring focus-within:ring-1 focus-within:ring-ring [&_.tiptap_p]:!leading-relaxed [&_.tiptap]:max-h-none [&_.tiptap]:min-h-full [&_.tiptap]:px-3 [&_.tiptap]:py-3"
              >
                {error ? <div className="p-3 text-sm text-destructive">{error}</div> : editorElement}
              </div>
            </div>

            {fileInput}

            <div
              className="px-4 pt-3 pb-[max(20px,env(safe-area-inset-bottom))]"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
            >
              <AskOverlay askRow={askRow}>
                <EditorActionBar
                  editorHandle={editorRef.current}
                  disabled={isSaving}
                  formatOpen={formatOpen}
                  onFormatOpenChange={setFormatOpen}
                  mobileExpanded={mobileExpanded}
                  onMobileExpandedChange={setMobileExpanded}
                  showAttach
                  onAttachClick={openFiles}
                  showExpand={false}
                  trailingContent={trailingActions}
                />
              </AskOverlay>
              {formatOpen && (
                <EditorToolbar
                  editor={toolbarEditor}
                  isVisible
                  inline
                  inlinePosition="below"
                  linkPopoverOpen={linkPopoverOpen}
                  onLinkPopoverOpenChange={setLinkPopoverOpen}
                  showSpecialInputControls
                />
              )}
            </div>
          </DrawerContent>
        </Drawer>
      </>
    )
  }

  return (
    <>
      <DiscardEditDialog {...stagedEdit.discardDialog} />
      <Dialog open={open} onOpenChange={(o) => !o && stagedEdit.requestClose()}>
        <DialogContent
          className="sm:max-w-lg"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={handleEscapeKeyDown}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>

          <div className="flex flex-col gap-4">
            <DateTimeField
              date={sendDate}
              time={sendTime}
              onDateChange={setSendDate}
              onTimeChange={setSendTime}
              disabled={isSaving}
              density="compact"
            />

            {restoredNotice}
            <div
              data-inline-edit
              className="rounded-surface border border-input bg-card overflow-hidden focus-within:border-ring focus-within:ring-1 focus-within:ring-ring [&_.tiptap]:overflow-y-auto [&_.tiptap]:px-3 [&_.tiptap]:py-3 [&_.tiptap]:min-h-[14rem] [&_.tiptap]:max-h-[24rem]"
            >
              {error ? <div className="p-3 text-sm text-destructive">{error}</div> : editorElement}
              {fileInput}
              <div className="border-t border-border/50 px-3 py-2">
                <AskOverlay askRow={askRow}>
                  <EditorActionBar
                    editorHandle={editorRef.current}
                    disabled={isSaving}
                    formatOpen={formatOpen}
                    onFormatOpenChange={setFormatOpen}
                    showAttach
                    onAttachClick={openFiles}
                    showExpand={false}
                    trailingContent={trailingActions}
                  />
                </AskOverlay>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

interface ScheduledEditActionsProps {
  isPending: boolean
  isPast: boolean
  compact: boolean
  canSubmit: boolean
  busy: boolean
  isSaving: boolean
  saveLabel: string
  deleteLabel: string
  onDelete: () => void
  onSendNow: () => void
  onSave: () => void
  saveWarning?: SendButtonWarning | null
}

export function ScheduledEditActions({
  isPending,
  isPast,
  compact,
  canSubmit,
  busy,
  isSaving,
  saveLabel,
  deleteLabel,
  onDelete,
  onSendNow,
  onSave,
  saveWarning,
}: ScheduledEditActionsProps) {
  const showSendNow = isPending && !isPast
  const primaryLabel = isSaving ? "Saving…" : saveLabel
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
        onPointerDown={(e) => e.preventDefault()}
        onClick={onDelete}
        disabled={busy}
        title={deleteLabel}
        aria-label={deleteLabel}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
      {showSendNow &&
        (compact ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            onPointerDown={(e) => e.preventDefault()}
            onClick={onSendNow}
            disabled={busy || !canSubmit}
            title="Send now"
            aria-label="Send now"
          >
            <Send className="h-4 w-4" />
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2.5 text-xs shrink-0"
            onPointerDown={(e) => e.preventDefault()}
            onClick={onSendNow}
            disabled={busy || !canSubmit}
          >
            <Send className="h-3.5 w-3.5 mr-1.5" />
            Send now
          </Button>
        ))}
      {isPending && (
        <Button
          type="button"
          size="sm"
          className="relative h-8 px-3 text-xs shrink-0"
          aria-label={saveWarning ? `${primaryLabel} — ${saveWarning.short}` : undefined}
          onPointerDown={(e) => e.preventDefault()}
          onClick={onSave}
          disabled={busy || !canSubmit}
        >
          {isSaving ? <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
          {primaryLabel}
          {saveWarning ? <SendWarningBadge tone={saveWarning.tone} /> : null}
        </Button>
      )}
    </>
  )
}
