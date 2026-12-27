import { useCallback, useEffect, useId, useMemo, useRef } from "react"
import { createPortal } from "react-dom"
import { CornerDownRight, X } from "@/components/icons"
import { ENCRYPTED_DICTATION_BLOCKED_REASON } from "@/components/encryption/stream-encryption-affordance"
import { toast } from "sonner"
import { RESTORE_REFUSAL_MESSAGE } from "@/lib/drafts/restore-refusal"
import {
  MessageComposer,
  FloatingComposerShell,
  ConversationReplyStrip,
  ScheduledMessagesPicker,
  useFloatingComposerAnchor,
  useFloatingComposerHeight,
  type ComposerControlHandle,
} from "@/components/composer"
import {
  EMPTY_ENQUEUE_ERROR,
  SCHEDULED_ENQUEUE_ERROR,
  useComposerCommandSend,
} from "@/components/composer/use-composer-command-send"
import { useComposerHandoffDrain } from "@/components/composer/use-composer-handoff-drain"
import { ComposePanePortal, ComposingInPaneBar, useComposePane } from "@/components/composer/compose-pane"
import { useHoldFeedRow } from "@/components/board/feed-row-hold"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useInputMode } from "@/hooks/use-input-mode"
import { appendQuoteReplyNode, type QuoteReplyData } from "@/components/timeline/quote-reply-context"
import { useDraftComposer, useScheduleMessage, useStashComposer, useStashedDraftOrigins } from "@/hooks"
import { relocateLoadedDraft } from "@/hooks/use-draft-message"
import { useOptionalSyncEngine } from "@/sync/sync-engine"
import { usePreferences } from "@/contexts"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { useWorkspaceStreams, type CachedStream } from "@/stores/workspace-store"
import { peekShareHandoffBatch } from "@/stores/composer-handoff-store"
import { useStreamFromStore } from "@/stores/stream-store"
import { EMPTY_DOC, isEmptyContent } from "@/lib/prosemirror-utils"
import { extractUploadedAttachments, materializePendingAttachmentReferences } from "@/components/timeline/message-input"
import type { AttachmentSummary } from "@/hooks/create-optimistic-bootstrap"
import type { JSONContent } from "@threahq/types"

const COMPOSER_POPOVER_SELECTOR = '[role="listbox"],[data-radix-popper-content-wrapper],[role="dialog"]'

export interface InlineComposerSubmit {
  contentJson: JSONContent
  attachmentIds?: string[]
  attachments?: AttachmentSummary[]
  enqueue?: true
}

interface InlineComposerFormProps {
  workspaceId: string
  streamId: string | undefined
  memoAnchorStreamId: string
  draftKey: string
  placeholder: string
  contextChip?: string
  docked?: boolean
  keepOpenAfterSend?: boolean
  replyTarget?: { title: string; moveDraftToKey: string; onCancel: () => void }
  restoreOnSignal?: { stashId: string | null; signal: number }
  autoFocus?: boolean
  pendingQuote?: QuoteReplyData | null
  onQuoteConsumed?: () => void
  rejectE2e?: string
  scheduleTarget?: { streamId: string; conversationId: string }
  commandConversationId?: string
  restoreStashedIdOnMount?: string | null
  focusSignal?: number
  onSubmit: (input: InlineComposerSubmit) => Promise<void>
  onClose: (opts?: { refocus?: boolean; quiet?: boolean }) => void
}

export function InlineComposerForm({
  workspaceId,
  streamId,
  memoAnchorStreamId,
  draftKey,
  placeholder,
  contextChip,
  docked,
  keepOpenAfterSend,
  replyTarget,
  restoreOnSignal,
  autoFocus = true,
  pendingQuote,
  onQuoteConsumed,
  rejectE2e,
  scheduleTarget,
  commandConversationId,
  restoreStashedIdOnMount,
  focusSignal,
  onSubmit,
  onClose,
}: InlineComposerFormProps) {
  const { preferences } = usePreferences()
  const streams = useWorkspaceStreams(workspaceId)
  const hostStream = useMemo<CachedStream | undefined>(
    () => (streamId ? streams.find((s) => s.id === streamId) : undefined),
    [streams, streamId]
  )
  const streamContext = useMentionStreamContext(workspaceId, hostStream)
  const idbHostStream = useStreamFromStore(workspaceId, streamId)
  const hostIsE2e = hostStream?.e2eEnabled === true || idbHostStream?.e2eEnabled === true

  const composer = useDraftComposer({ workspaceId, draftKey, scopeId: draftKey })
  const syncEngine = useOptionalSyncEngine()
  const stash = useStashComposer(composer, workspaceId, draftKey)
  const stashOrigins = useStashedDraftOrigins(workspaceId, stash.originByDraftId)
  const scheduleMessage = useScheduleMessage(workspaceId)
  const { planSend, dispatchCommand } = useComposerCommandSend(workspaceId, streamId, commandConversationId)

  const restoreOnMountRef = useRef(restoreStashedIdOnMount ?? null)
  useEffect(() => {
    const id = restoreOnMountRef.current
    if (!id || !composer.isLoaded) return
    restoreOnMountRef.current = null
    if (peekShareHandoffBatch(workspaceId, draftKey)) return
    stash.handleRestoreStashed(id).then(
      (result) => {
        if (!result.ok) {
          console.error(`[board] mount restore of ${id} refused: ${result.reason}`)
          toast.error(RESTORE_REFUSAL_MESSAGE[result.reason])
        }
      },
      (err) => console.error(`[board] mount restore of ${id} threw`, err)
    )
  }, [composer.isLoaded, stash, workspaceId, draftKey])

  const lastFocusSignalRef = useRef(focusSignal)
  useEffect(() => {
    if (focusSignal === undefined || focusSignal === lastFocusSignalRef.current) return
    lastFocusSignalRef.current = focusSignal
    composerControlRef.current?.focus()
  }, [focusSignal])

  const lastRestoreSignalRef = useRef(restoreOnSignal?.signal)
  useEffect(() => {
    if (!restoreOnSignal || restoreOnSignal.signal === lastRestoreSignalRef.current) return
    if (!restoreOnSignal.stashId) {
      lastRestoreSignalRef.current = restoreOnSignal.signal
      return
    }
    if (!composer.isLoaded) return
    lastRestoreSignalRef.current = restoreOnSignal.signal
    const stashId = restoreOnSignal.stashId
    stash.handleRestoreStashed(stashId).then(
      (result) => {
        if (!result.ok) {
          console.error(`[board] signal restore of ${stashId} refused: ${result.reason}`)
          toast.error(RESTORE_REFUSAL_MESSAGE[result.reason])
        }
      },
      (err) => console.error(`[board] signal restore of ${stashId} threw`, err)
    )
  }, [restoreOnSignal, composer.isLoaded, stash])

  const composerControlRef = useRef<ComposerControlHandle | null>(null)
  const composerRef = useRef(composer)
  composerRef.current = composer
  const draftKeyRef = useRef(draftKey)
  draftKeyRef.current = draftKey
  const restoreUnsentInto = (sentFrom: string, unsent: JSONContent) => {
    if (draftKeyRef.current === sentFrom) composerRef.current.restoreUnsent([unsent])
  }
  useComposerHandoffDrain({ workspaceId, target: draftKey, draftKey, composer, stash, controlRef: composerControlRef })
  useEffect(() => {
    if (!pendingQuote || !composer.isLoaded) return
    const raf = requestAnimationFrame(() => {
      composerRef.current.setContent(appendQuoteReplyNode(composerRef.current.content, pendingQuote))
      composerControlRef.current?.focusAfterQuoteReply()
      onQuoteConsumed?.()
    })
    return () => cancelAnimationFrame(raf)
  }, [pendingQuote, composer.isLoaded, onQuoteConsumed])

  const canSubmit = composer.canSend

  const containerRef = useRef<HTMLDivElement>(null)
  const isEmptyRef = useRef(true)
  isEmptyRef.current = isEmptyContent(composer.content) && composer.pendingAttachments.length === 0

  const isMobileOrCoarse = useIsMobileOrCoarse()
  const quietFocusOnSend = useInputMode() === "touch"
  const anchor = useFloatingComposerAnchor()
  const floating = isMobileOrCoarse && anchor !== null && !docked
  const formId = useId()
  const anchorEl = anchor?.el
  const claim = anchor?.claim
  const release = anchor?.release
  const claimantId = anchor?.claimantId
  const holdsFloatingSlot = floating && (claimantId === null || claimantId === formId)

  const pane = useComposePane(draftKey, { claim: !floating, offer: !floating })
  useHoldFeedRow(pane.open)
  const paneOpenRef = useRef(pane.open)
  paneOpenRef.current = pane.open
  const pendingRefocusRef = useRef(false)

  useEffect(() => {
    if (!floating || !claim || !release) return
    claim(formId)
    return () => release(formId)
  }, [floating, claim, release, formId])

  const wasClaimantRef = useRef(false)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (!floating) return
    if (claimantId === formId) {
      wasClaimantRef.current = true
      return
    }
    if (!wasClaimantRef.current) return
    void composerRef.current.flushDraft()
    onCloseRef.current()
  }, [floating, claimantId, formId])

  const shellRef = useFloatingComposerHeight({
    anchorEl,
    ownerId: formId,
    active: holdsFloatingSlot && anchorEl != null,
  })

  const markerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!holdsFloatingSlot || !anchorEl) return
    const center = () => markerRef.current?.scrollIntoView({ block: "center" })
    const raf = requestAnimationFrame(center)
    const deadline = performance.now() + 2000
    let lastHeight = anchorEl.clientHeight
    const ro = new ResizeObserver(() => {
      const height = anchorEl.clientHeight
      if (height < lastHeight && performance.now() < deadline) center()
      lastHeight = height
    })
    ro.observe(anchorEl)
    const timer = setTimeout(() => ro.disconnect(), 2200)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(timer)
      ro.disconnect()
    }
  }, [holdsFloatingSlot, anchorEl])

  const handleFloatingClose = useCallback(async () => {
    await composerRef.current.flushDraft()
    onCloseRef.current()
  }, [])

  const handleBlur = useCallback(() => {
    requestAnimationFrame(() => {
      const container = containerRef.current
      if (!container) return
      if (!document.hasFocus()) return
      if (paneOpenRef.current) return
      const active = document.activeElement
      if (active && (container.contains(active) || active.closest(COMPOSER_POPOVER_SELECTOR))) return
      if (!isEmptyRef.current) return
      onClose()
    })
  }, [onClose])

  const staysOpenOnSend = (docked === true || keepOpenAfterSend === true) && !floating
  const finishSend = () => {
    const fromPane = pane.open
    pane.close()
    if (!staysOpenOnSend) {
      onClose({ refocus: true, quiet: quietFocusOnSend })
      return
    }
    if (quietFocusOnSend) return
    if (fromPane) {
      pendingRefocusRef.current = true
      return
    }
    const active = document.activeElement
    if (
      active &&
      active !== document.body &&
      !containerRef.current?.contains(active) &&
      !active.closest(COMPOSER_POPOVER_SELECTOR)
    ) {
      return
    }
    composerControlRef.current?.focus()
  }

  useEffect(() => {
    if (pane.open || !pendingRefocusRef.current) return
    pendingRefocusRef.current = false
    composerControlRef.current?.focus()
  }, [pane.open])

  const resolveSent = async (content: JSONContent, attachmentIds: string[], done = "Sent") => {
    try {
      await composer.resolveDraft({ content, attachmentIds })
    } catch {
      toast.error(`${done}, but the draft could not be updated.`)
    }
  }

  const handleSubmit = async (editorContent?: JSONContent) => {
    if (!composer.canSend) return
    const sentFrom = draftKey

    if (rejectE2e && hostIsE2e) {
      toast.error(rejectE2e)
      return
    }

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const liveContent = editorContent ?? composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)

    const sendPlan = planSend(normalizedContent)
    if (sendPlan?.kind === "empty-enqueue") {
      toast.error(EMPTY_ENQUEUE_ERROR)
      return
    }
    if (sendPlan?.kind === "command") {
      composer.setIsSending(true)
      composer.setContent(EMPTY_DOC)
      try {
        await dispatchCommand(sendPlan, null)
      } catch {
        restoreUnsentInto(sentFrom, normalizedContent)
        toast.error("Failed to queue command. Please try again.")
        composer.setIsSending(false)
        return
      }
      await resolveSent(
        normalizedContent,
        pendingAttachments.map((attachment) => attachment.id)
      )
      finishSend()
      composer.setIsSending(false)
      return
    }

    const enqueuePlan = sendPlan?.kind === "enqueue-message" ? sendPlan : null
    const messageContent = enqueuePlan?.content ?? normalizedContent
    const attachments = extractUploadedAttachments(messageContent)
    const attachmentIds = attachments.map((a) => a.id)

    composer.setIsSending(true)
    composer.setContent(EMPTY_DOC)
    try {
      await onSubmit({
        contentJson: messageContent,
        attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        ...(enqueuePlan && { enqueue: true as const }),
      })
    } catch {
      restoreUnsentInto(sentFrom, normalizedContent)
      toast.error("Couldn't post. Please try again.")
      composer.setIsSending(false)
      return
    }
    await resolveSent(normalizedContent, attachmentIds)
    finishSend()
    composer.setIsSending(false)
  }

  const handleSchedule = async (when: Date) => {
    if (!composer.canSend || !scheduleTarget) return
    const sentFrom = draftKey

    if (rejectE2e && hostIsE2e) {
      toast.error(rejectE2e)
      return
    }
    const plan = planSend(composer.content)
    if (plan && plan.kind !== "command") {
      toast.error(SCHEDULED_ENQUEUE_ERROR)
      return
    }

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const normalizedContent = materializePendingAttachmentReferences(composer.content, pendingAttachments)
    const attachmentIds = extractUploadedAttachments(normalizedContent).map((a) => a.id)

    composer.setIsSending(true)
    composer.setContent(EMPTY_DOC)
    try {
      await scheduleMessage.mutateAsync({
        streamId: scheduleTarget.streamId,
        contentJson: normalizedContent,
        attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        scheduledFor: when.toISOString(),
        conversation: { intent: "existing", conversationId: scheduleTarget.conversationId },
      })
    } catch {
      restoreUnsentInto(sentFrom, normalizedContent)
      toast.error("Couldn't schedule. Please try again.")
      composer.setIsSending(false)
      return
    }
    await resolveSent(normalizedContent, attachmentIds, "Scheduled")
    finishSend()
    composer.setIsSending(false)
  }

  const stashPickerProps = {
    workspaceId,
    drafts: stash.drafts,
    originById: stashOrigins,
    canStashCurrent: composer.canSend,
    onStashCurrent: stash.handleStashDraft,
    onRestore: stash.handleRestoreStashed,
    onDelete: stash.handleDeleteStashed,
    onOpenChange: stash.setPileOpen,
    controlsDisabled: composer.isSending,
  } as const

  const schedulePickerProps =
    scheduleTarget && !hostIsE2e
      ? ({
          workspaceId,
          streamId: scheduleTarget.streamId,
          canSchedule: composer.canSend,
          onSchedule: handleSchedule,
          controlsDisabled: composer.isSending,
        } as const)
      : null

  const contextChipNode = contextChip ? (
    <div className="flex w-fit min-w-0 max-w-full items-center gap-1 rounded-control bg-muted px-2 py-0.5 text-xs text-muted-foreground">
      <CornerDownRight className="h-3 w-3 shrink-0" />
      <span className="truncate">{contextChip}</span>
    </div>
  ) : null

  const handleCancelReplyTarget = useCallback(async () => {
    if (!replyTarget) return
    await composerRef.current.flushDraft({ keepEmpty: true })
    await relocateLoadedDraft(workspaceId, draftKey, replyTarget.moveDraftToKey)
    syncEngine?.kickOperationQueue()
    replyTarget.onCancel()
  }, [replyTarget, workspaceId, draftKey, syncEngine])

  const replyTargetNode = replyTarget ? (
    <ConversationReplyStrip title={replyTarget.title} onCancel={() => void handleCancelReplyTarget()} />
  ) : null
  const headerNode = replyTargetNode ?? (contextChipNode && <div className="mb-1">{contextChipNode}</div>)

  const sharedComposerProps = {
    content: composer.content,
    onContentChange: composer.handleContentChange,
    pendingAttachments: composer.pendingAttachments,
    onRemoveAttachment: composer.handleRemoveAttachment,
    onCancelAttachmentUpload: composer.handleCancelAttachmentUpload,
    workspaceId,
    streamId: hostStream?.id,
    memoAnchorStreamId,
    commandStreamId: streamId ?? null,
    fileInputRef: composer.fileInputRef,
    onFileSelect: composer.handleFileSelect,
    onFileUpload: composer.uploadFile,
    imageCount: composer.imageCount,
    onSubmit: handleSubmit,
    canSubmit,
    isSubmitting: composer.isSending,
    hasFailed: composer.hasFailed,
    placeholder,
    dictationBlockedReason: hostIsE2e ? ENCRYPTED_DICTATION_BLOCKED_REASON : undefined,
    messageSendMode: preferences?.messageSendMode ?? "enter",
    scopeId: draftKey,
    streamContext,
    onStashDraft: stash.handleStashDraft,
    stashedDrafts: stashPickerProps,
    scheduledMessagesTrigger: schedulePickerProps ? <ScheduledMessagesPicker {...schedulePickerProps} /> : undefined,
    scheduledMessagesTriggerFab: schedulePickerProps ? (
      <ScheduledMessagesPicker {...schedulePickerProps} size="fab" />
    ) : undefined,
  } as const

  const editor = (
    <MessageComposer
      {...sharedComposerProps}
      composerRef={composerControlRef}
      autoFocus={autoFocus}
      initialMobileChromeOpen={!docked}
      expandHref={pane.expandHref}
      sideHref={pane.sideHref}
      onEscapeBlur={async () => {
        await composer.flushDraft()
        onClose({ refocus: true })
      }}
    />
  )

  if (floating && anchorEl) {
    return (
      <>
        <div ref={markerRef} data-floating-composer-marker aria-hidden />
        {holdsFloatingSlot &&
          createPortal(
            <FloatingComposerShell ref={shellRef}>
              <div ref={containerRef} onBlur={handleBlur}>
                <div className="mb-1 flex items-center gap-2">
                  {contextChipNode}
                  <button
                    type="button"
                    aria-label="Close composer"
                    onClick={handleFloatingClose}
                    className="ml-auto shrink-0 rounded-full bg-muted p-2 text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {editor}
              </div>
            </FloatingComposerShell>,
            anchorEl
          )}
      </>
    )
  }

  return (
    <div ref={containerRef} className={docked ? undefined : "mt-3"} onBlur={handleBlur}>
      {pane.slot && (
        <ComposePanePortal id={pane.id} slot={pane.slot}>
          {headerNode}
          <div className="min-h-0 flex-1">
            <MessageComposer
              {...sharedComposerProps}
              composerRef={composerControlRef}
              expanded
              autoFocus
              onCollapse={pane.close}
            />
          </div>
        </ComposePanePortal>
      )}
      {pane.open ? (
        <ComposingInPaneBar draft={composer.content} onGoTo={pane.goTo} onWriteHere={pane.close} />
      ) : (
        <>
          {headerNode}
          {editor}
        </>
      )}
    </div>
  )
}
