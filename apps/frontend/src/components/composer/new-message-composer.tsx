import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { ComposeIcon } from "@/components/icons"
import { CompanionModes, StreamTypes, type JSONContent } from "@threahq/types"
import {
  FloatingComposerShell,
  MessageComposer,
  ScheduledMessagesPicker,
  StreamTargetPicker,
  type ComposerSubmitOptions,
  type MessageComposerProps,
} from "@/components/composer"
import { EmptyDescription, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { InlinePicker, SENTENCE_LINE, SENTENCE_TITLE } from "@/components/ui/inline-picker"
import { SelectContent, SelectItem } from "@/components/ui/select"
import { usePanel, usePreferences } from "@/contexts"
import {
  useComposerHeightPublish,
  useDecryptedDraftPreviews,
  useDraftComposer,
  useDraftScratchpads,
  useIsMobile,
  isDraftId,
  useScheduleMessage,
  useStashComposer,
  useStashedDraftOrigins,
  useStreamOrDraft,
} from "@/hooks"
import {
  EMPTY_ENQUEUE_ERROR,
  SCHEDULED_ENQUEUE_ERROR,
  useComposerCommandSend,
} from "@/components/composer/use-composer-command-send"
import { useConnectionState } from "@/components/layout/connection-status"
import { referenceAudienceTargetFor, useReferenceAudience } from "@/hooks/use-reference-audience"
import { useSharePrivacyConfirm } from "@/hooks/use-share-privacy-confirm"
import { isPrivacyConfirmationError } from "@/lib/share-privacy-toast"
import { GUEST_DM_CLOSED_REASON, isGuestDmPolicyError } from "@/lib/guest-dm-policy"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { useWorkspaceStreams, type CachedStream } from "@/stores/workspace-store"
import { hasSeededDraftCache } from "@/stores/draft-store"
import { getPromotedStreamId } from "@/lib/draft-promotions"
import {
  DraftAgentInlinePicker,
  DraftAgentTuning,
  useDraftAgentSentence,
} from "@/components/timeline/draft-empty-state"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { extractUploadedAttachments, materializePendingAttachmentReferences } from "@/components/timeline/message-input"
import { isPostableStream, newScratchpadModeOf } from "@/lib/board-post-target"
import {
  readTargetMru,
  pushTargetMru,
  readDraftTarget,
  writeDraftTarget,
  readDraftType,
  writeDraftType,
  subscribeDraftSettings,
  type NewMessageType,
} from "@/lib/board-target-store"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"
import { notifyComposePosted } from "@/stores/board-flash-store"
import { clearUnfilteredBoardPlaces } from "@/lib/board/place-storage"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { cn } from "@/lib/utils"

type DraftScratchpad = NonNullable<ReturnType<ReturnType<typeof useDraftScratchpads>["getScratchpad"]>>

interface NewMessageDraft {
  targetValue: string
  changeTarget: (value: string) => void
  type: NewMessageType
  changeType: (type: NewMessageType) => void
  recents: string[]
  selectedStream: CachedStream | undefined
  newScratchpad: DraftScratchpad | undefined
  targetId: string | undefined
  typeFixed: boolean
}

function useNewMessageDraft(
  workspaceId: string,
  getScratchpad: (id: string) => DraftScratchpad | undefined
): NewMessageDraft {
  const streams = useWorkspaceStreams(workspaceId)
  const recents = useMemo(() => readTargetMru(workspaceId), [workspaceId])

  const targetValue = useSyncExternalStore(subscribeDraftSettings, () => readDraftTarget(workspaceId))
  const type = useSyncExternalStore(subscribeDraftSettings, () => readDraftType(workspaceId))

  const changeTarget = useCallback((value: string) => writeDraftTarget(workspaceId, value), [workspaceId])
  const changeType = useCallback((next: NewMessageType) => writeDraftType(workspaceId, next), [workspaceId])

  const selectedStream = useMemo<CachedStream | undefined>(
    () => streams.find((s) => s.id === targetValue && isPostableStream(s)),
    [streams, targetValue]
  )

  const newScratchpad = isDraftId(targetValue) ? getScratchpad(targetValue) : undefined
  const targetId = selectedStream?.id ?? newScratchpad?.id
  const targetsLoaded = isDraftId(targetValue) ? hasSeededDraftCache(workspaceId) : streams.length > 0

  useEffect(() => {
    if (targetValue && targetsLoaded && !targetId) changeTarget("")
  }, [targetValue, targetsLoaded, targetId, changeTarget])

  const typeFixed = !!newScratchpad || selectedStream?.type === StreamTypes.SCRATCHPAD

  return { targetValue, changeTarget, type, changeType, recents, selectedStream, newScratchpad, targetId, typeFixed }
}

interface SentSnapshot {
  content: JSONContent
  attachmentIds: string[]
}

function clearDraftSettings(workspaceId: string): void {
  writeDraftTarget(workspaceId, "")
  writeDraftType(workspaceId, null)
}

const TYPE_LABELS: Record<NewMessageType, string> = { message: "a message", topic: "a new topic" }

const isQuickNote = (scratchpad: DraftScratchpad) =>
  scratchpad.companionMode === CompanionModes.OFF && !scratchpad.agentBotId

function NewScratchpadLines({ workspaceId, draftId }: { workspaceId: string; draftId: string }) {
  const sentence = useDraftAgentSentence(workspaceId, draftId)
  if (!sentence.answeredBy) return <EmptyDescription className={SENTENCE_LINE}>just for you</EmptyDescription>
  return (
    <>
      <EmptyDescription className={SENTENCE_LINE}>
        with <DraftAgentInlinePicker sentence={sentence} />
      </EmptyDescription>
      <DraftAgentTuning sentence={sentence} />
    </>
  )
}

function NewMessageEmptyState({
  workspaceId,
  draft,
  onPickTarget,
  pickDisabled,
}: {
  workspaceId: string
  draft: NewMessageDraft
  onPickTarget: (value: string) => void
  pickDisabled: boolean
}) {
  const { newScratchpad } = draft
  const newScratchpadLabel = newScratchpad && (isQuickNote(newScratchpad) ? "a new quick note" : "a new scratchpad")
  return (
    <div
      data-slot="empty"
      className="grid h-full grid-rows-[1fr_auto_1fr] justify-items-center gap-3 text-balance p-6 text-center md:p-12"
    >
      <EmptyMedia variant="icon" className="mb-0 self-end">
        <ComposeIcon />
      </EmptyMedia>
      <EmptyTitle className={SENTENCE_TITLE}>
        Write to{" "}
        <StreamTargetPicker
          workspaceId={workspaceId}
          value={draft.targetValue}
          valueLabel={newScratchpadLabel}
          onChange={onPickTarget}
          disabled={pickDisabled}
          includeNewOptions
          recents={draft.recents}
          placeholder="pick a stream"
        />
      </EmptyTitle>
      <div className="flex max-w-sm flex-col items-center gap-1 self-start">
        {newScratchpad && <NewScratchpadLines workspaceId={workspaceId} draftId={newScratchpad.id} />}
        {!draft.typeFixed && (
          <EmptyDescription className={SENTENCE_LINE}>
            as{" "}
            <InlinePicker
              label="Message type"
              value={draft.type}
              shown={TYPE_LABELS[draft.type]}
              onPick={(next) => {
                if (next === "message" || next === "topic") draft.changeType(next)
              }}
            >
              <SelectContent>
                <SelectItem value="message">Message</SelectItem>
                <SelectItem value="topic">New topic</SelectItem>
              </SelectContent>
            </InlinePicker>
          </EmptyDescription>
        )}
      </div>
    </div>
  )
}

export function NewMessageComposer({ workspaceId }: { workspaceId: string }) {
  const { createScratchpad, deleteScratchpad, getScratchpad } = useDraftScratchpads(workspaceId)
  const draft = useNewMessageDraft(workspaceId, getScratchpad)
  const { targetValue, selectedStream, newScratchpad, targetId } = draft
  const navigate = useNavigate()
  const { inFirstColumn } = usePanel()
  const isMobile = useIsMobile()
  const { preferences } = usePreferences()
  const isOffline = useConnectionState() === "offline"
  const scheduleMessage = useScheduleMessage(workspaceId)
  const { sendMessage } = useStreamOrDraft(workspaceId, targetId ?? "", !!targetId)
  const { planSend, dispatchCommand } = useComposerCommandSend(workspaceId, targetId)
  const streamContext = useMentionStreamContext(workspaceId, selectedStream)
  const composer = useDraftComposer({
    workspaceId,
    draftKey: NEW_MESSAGE_DRAFT_KEY,
    scopeId: NEW_MESSAGE_DRAFT_KEY,
  })
  const { sendWarning, audienceByStreamId, awaitSendWarning } = useReferenceAudience({
    workspaceId,
    target: selectedStream ? referenceAudienceTargetFor(selectedStream.id, selectedStream) : null,
    content: composer.content,
  })

  const stash = useStashComposer(composer, workspaceId, NEW_MESSAGE_DRAFT_KEY)
  const stashPreviewInputs = useMemo(
    () => stash.drafts.map((stashed) => ({ draft: stashed, rootStreamId: undefined })),
    [stash.drafts]
  )
  const stashPreviews = useDecryptedDraftPreviews(workspaceId, stashPreviewInputs)
  const stashOrigins = useStashedDraftOrigins(workspaceId, stash.originByDraftId)

  const [expandRequested, setExpandRequested] = useState(false)
  const expanded = expandRequested && !isMobile
  const composerHeightRef = useComposerHeightPublish({ active: !expanded })

  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setError(null)
  }, [targetValue, draft.type])

  const { block: blockOnPrivacy, clear: clearPrivacyBlock } = useSharePrivacyConfirm({
    toastId: `share-privacy-draft-${NEW_MESSAGE_DRAFT_KEY}`,
    content: composer.content,
    confirmLabel: "Share anyway",
    onConfirm: () => void handleSubmit(undefined, { confirmedPrivacyWarning: true }),
  })

  const sendsMessage = draft.type === "message" || draft.typeFixed
  const canPost = composer.canSend && !!targetId

  const mountedRef = useRef(false)
  const postedTopicRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (postedTopicRef.current) notifyComposePosted()
    }
  }, [])

  const landIn = (landingStreamId: string) => {
    if (mountedRef.current) navigate(`/w/${workspaceId}/s/${landingStreamId}`, { replace: true })
  }

  const settleAndLand = async (sentTo: string, sent: SentSnapshot, draftStuck: string) => {
    try {
      await composer.resolveDraft(sent)
    } catch {
      setError(draftStuck)
      return
    }
    if (readDraftTarget(workspaceId) === sentTo) clearDraftSettings(workspaceId)
    if (!isDraftId(sentTo)) pushTargetMru(workspaceId, sentTo)
    landIn(getPromotedStreamId(workspaceId, sentTo) ?? sentTo)
  }

  const composerBusy = composer.isUploading || composer.isSending

  const pickTarget = useStableCallback(async (value: string) => {
    const replaced = newScratchpad?.id
    const companionMode = newScratchpadModeOf(value)
    setError(null)
    try {
      draft.changeTarget(companionMode ? await createScratchpad(companionMode) : value)
      if (replaced) await deleteScratchpad(replaced)
    } catch (err) {
      console.error("Failed to switch the New message target", err)
      setError("Couldn't change where this goes. Please try again.")
    }
  })

  const handleSubmit = useStableCallback(async (editorContent?: JSONContent, options?: ComposerSubmitOptions) => {
    if (!targetId || !composer.canSend) return
    clearPrivacyBlock()

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const liveContent = editorContent ?? composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)

    const sendPlan = planSend(normalizedContent)
    if (sendPlan?.kind === "empty-enqueue") {
      setError(EMPTY_ENQUEUE_ERROR)
      return
    }
    if (sendPlan?.kind === "enqueue-message" && !sendsMessage) {
      setError(TOPIC_ENQUEUE_ERROR)
      return
    }
    setError(null)
    const command = sendPlan?.kind === "command" ? sendPlan : null
    const enqueuePlan = sendPlan?.kind === "enqueue-message" ? sendPlan : null

    const messageContent = enqueuePlan?.content ?? normalizedContent
    const uploadedAttachments = extractUploadedAttachments(messageContent)
    const attachmentIds = uploadedAttachments.map((a) => a.id)
    const payload = {
      contentJson: messageContent,
      attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
      attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
      confirmedPrivacyWarning: options?.confirmedPrivacyWarning,
    }

    composer.setIsSending(true)
    composer.setContent(EMPTY_DOC)
    try {
      try {
        if (command) await dispatchCommand(command, null)
        else
          await sendMessage({
            ...payload,
            ...(enqueuePlan && { enqueue: true as const }),
            ...(!sendsMessage && { conversation: { intent: "new" as const } }),
          })
      } catch (err) {
        const restored = composer.restoreUnsent([liveContent])
        if (command) setError("Failed to queue command. Please try again.")
        else if (isPrivacyConfirmationError(err)) blockOnPrivacy(restored)
        else if (isGuestDmPolicyError(err)) setError(GUEST_DM_CLOSED_REASON)
        else if (sendsMessage) setError("Couldn't send the message. Please try again.")
        else setError("Couldn't post the topic. Please try again.")
        return
      }

      const draftStuck = command
        ? "Command queued, but the draft could not be updated."
        : "Message sent, but the draft could not be updated."
      if (!command && !sendsMessage) {
        postedTopicRef.current = true
        clearUnfilteredBoardPlaces(workspaceId)
      }
      await settleAndLand(targetId, { content: liveContent, attachmentIds }, draftStuck)
    } finally {
      composer.setIsSending(false)
    }
  })

  const handleSchedule = useStableCallback(async (when: Date, options?: ComposerSubmitOptions) => {
    if (!selectedStream || !composer.canSend) return
    const plan = planSend(composer.content)
    if (plan && plan.kind !== "command") {
      setError(SCHEDULED_ENQUEUE_ERROR)
      return
    }
    setError(null)

    const liveContent = composer.content
    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)
    const attachmentIds = extractUploadedAttachments(normalizedContent).map((a) => a.id)

    composer.setIsSending(true)
    composer.setContent(EMPTY_DOC)
    try {
      try {
        await scheduleMessage.mutateAsync({
          streamId: selectedStream.id,
          contentJson: normalizedContent,
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
          scheduledFor: when.toISOString(),
          conversation: sendsMessage ? undefined : { intent: "new" },
          confirmedPrivacyWarning: options?.confirmedPrivacyWarning,
        })
      } catch (err) {
        composer.restoreUnsent([liveContent])
        setError(err instanceof Error ? err.message : "Could not schedule message")
        return
      }
      await settleAndLand(
        selectedStream.id,
        { content: liveContent, attachmentIds },
        "Message scheduled, but the draft could not be updated."
      )
    } finally {
      composer.setIsSending(false)
    }
  })

  const scheduleProps = selectedStream
    ? ({
        workspaceId,
        streamId: selectedStream.id,
        canSchedule: composer.canSend,
        onSchedule: handleSchedule,
        controlsDisabled: composer.isSending,
      } as const)
    : null

  const placeholder = isOffline ? "Type a message (sent when back online)" : placeholderFor(targetId, sendsMessage)

  const composerProps = {
    content: composer.content,
    jumboEmojiPreview: true,
    sendWarning,
    audienceByStreamId,
    awaitSendWarning,
    onContentChange: composer.handleContentChange,
    pendingAttachments: composer.pendingAttachments,
    onRemoveAttachment: composer.handleRemoveAttachment,
    onCancelAttachmentUpload: composer.handleCancelAttachmentUpload,
    contextRefs: composer.contextRefs,
    workspaceId,
    streamId: targetId,
    commandStreamId: targetId ?? null,
    fileInputRef: composer.fileInputRef,
    onFileSelect: composer.handleFileSelect,
    onFileUpload: composer.uploadFile,
    imageCount: composer.imageCount,
    onSubmit: handleSubmit,
    canSubmit: canPost,
    isSubmitting: composer.isSending,
    hasFailed: composer.hasFailed,
    placeholder,
    messageSendMode: preferences?.messageSendMode ?? "enter",
    scopeId: NEW_MESSAGE_DRAFT_KEY,
    streamContext,
    onStashDraft: stash.handleStashDraft,
    stashedDrafts: {
      workspaceId,
      drafts: stash.drafts,
      previewById: stashPreviews,
      originById: stashOrigins,
      canStashCurrent: composer.canSend,
      onStashCurrent: stash.handleStashDraft,
      onRestore: stash.handleRestoreStashed,
      onDelete: stash.handleDeleteStashed,
      onOpenChange: stash.setPileOpen,
      controlsDisabled: composer.isSending,
    },
    scheduledMessagesTrigger: scheduleProps ? <ScheduledMessagesPicker {...scheduleProps} /> : undefined,
    scheduledMessagesTriggerFab: scheduleProps ? <ScheduledMessagesPicker {...scheduleProps} size="fab" /> : undefined,
  } satisfies Partial<MessageComposerProps>

  return (
    <div
      className="relative isolate min-h-0 flex-1 overflow-hidden"
      data-editor-zone={inFirstColumn ? "main" : "panel"}
    >
      {expanded && (
        <div className="absolute inset-0 z-30 flex flex-col bg-background">
          <div className="min-h-0 flex-1">
            <MessageComposer {...composerProps} expanded autoFocus onCollapse={() => setExpandRequested(false)} />
          </div>
          {error && <p className="shrink-0 px-4 pb-3 text-sm text-destructive">{error}</p>}
        </div>
      )}
      <div
        className={cn(
          "h-full [scrollbar-gutter:stable] overflow-y-auto overflow-x-hidden overscroll-y-contain",
          expanded && "hidden"
        )}
        style={{ paddingBottom: "var(--composer-height, 0px)" }}
      >
        <NewMessageEmptyState
          workspaceId={workspaceId}
          draft={draft}
          onPickTarget={pickTarget}
          pickDisabled={composerBusy}
        />
      </div>
      <FloatingComposerShell ref={composerHeightRef} hidden={expanded}>
        {!expanded && (
          <MessageComposer {...composerProps} autoFocus={!isMobile} onExpandClick={() => setExpandRequested(true)} />
        )}
        {!expanded && error && <p className="mt-2 text-sm text-destructive">{error}</p>}
      </FloatingComposerShell>
    </div>
  )
}

const TOPIC_ENQUEUE_ERROR = "New topics can't use /enqueue."

function placeholderFor(targetId: string | undefined, sendsMessage: boolean): string {
  if (!targetId) return "Pick where to post, then write…"
  return sendsMessage ? "Write a message…" : "Write a post…"
}
