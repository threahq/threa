import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useMatch, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { LayoutGrid, MessageSquare } from "lucide-react"
import { type JSONContent } from "@threahq/types"
import {
  MessageComposer,
  ScheduledMessagesPicker,
  StreamTargetPicker,
  type ComposerControlHandle,
  type ComposerSubmitOptions,
} from "@/components/composer"
import { OverlayComposerShell } from "@/components/composer/overlay-composer-shell"
import { useComposePaneLinks } from "@/components/composer/compose-pane"
import { PaneHeader } from "@/components/panes"
import { SidePanel, SidePanelContent } from "@/components/ui/side-panel"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { createComposePanelId, usePanel, usePreferences, useRevealReady } from "@/contexts"
import {
  useDecryptedDraftPreviews,
  useDraftComposer,
  useScheduleMessage,
  useStashComposer,
  useStashedDraftOrigins,
  useStreamName,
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
import { useCreateBoardPost, type BoardPostTarget } from "@/hooks/use-conversations"
import { useBoardDraftsReady, useScopeDraftPreview } from "@/hooks/use-scope-draft-preview"
import { useWorkspaceStreams, type CachedStream } from "@/stores/workspace-store"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { extractUploadedAttachments, materializePendingAttachmentReferences } from "@/components/timeline/message-input"
import { isNewStreamTarget, isPostableStream, targetForValue } from "@/lib/board-post-target"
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
import { notifyComposePosted, openCompose } from "@/stores/compose-overlay-store"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { streamOfPane } from "@/components/layout/sidebar/stream-pick"
import { panelIdsOf } from "@/lib/panel-tabs"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"

export interface NewMessageOpenOptions {
  target?: string
  type?: NewMessageType
  focus?: boolean
}

interface NewMessageOverlayProps {
  workspaceId: string
  open: boolean
  focusRequest?: number
  onOpenChange: (open: boolean) => void
  onPosted?: (conversationId?: string) => void
}

export function NewMessageOverlay({
  workspaceId,
  open,
  focusRequest = 0,
  onOpenChange,
  onPosted,
}: NewMessageOverlayProps) {
  const draft = useNewMessageDraft(workspaceId, open)

  return (
    <OverlayComposerShell
      open={open}
      onOpenChange={onOpenChange}
      title="New message"
      header={<NewMessageHeaderControls workspaceId={workspaceId} draft={draft} />}
    >
      <NewMessageBody
        workspaceId={workspaceId}
        draft={draft}
        focusRequest={focusRequest}
        onClose={() => onOpenChange(false)}
        onPosted={onPosted}
      />
    </OverlayComposerShell>
  )
}

export function NewMessagePanel({ workspaceId, className }: { workspaceId: string; className?: string }) {
  const { closeTab } = usePanel()
  const draft = useNewMessageDraft(workspaceId, true)
  useRevealReady(true)
  const posted = useRef<{ conversationId?: string } | null>(null)
  useEffect(
    () => () => {
      if (posted.current) notifyComposePosted(posted.current.conversationId)
    },
    []
  )

  return (
    <SidePanel className={className} data-editor-zone="panel">
      <PaneHeader
        workspaceId={workspaceId}
        name="New message"
        title={<span className="truncate font-medium">New message</span>}
      >
        <NewMessageHeaderControls workspaceId={workspaceId} draft={draft} />
      </PaneHeader>
      <SidePanelContent className="flex flex-col">
        <NewMessageBody
          workspaceId={workspaceId}
          draft={draft}
          onClose={() => closeTab(createComposePanelId(NEW_MESSAGE_DRAFT_KEY))}
          onPosted={(conversationId) => {
            posted.current = { conversationId }
          }}
        />
      </SidePanelContent>
    </SidePanel>
  )
}

export function useNewMessage(workspaceId: string): {
  href: string | undefined
  prefill: (options?: NewMessageOpenOptions) => void
  open: (options?: NewMessageOpenOptions) => void
} {
  const { expandHref } = useComposePaneLinks(NEW_MESSAGE_DRAFT_KEY, !useIsMobileOrCoarse())
  const navigate = useNavigate()
  const draftsReady = useBoardDraftsReady(workspaceId)
  const hasDraft = useScopeDraftPreview(workspaceId, NEW_MESSAGE_DRAFT_KEY) !== null
  const draftIsKnownEmpty = draftsReady && !hasDraft

  const prefill = useStableCallback((options?: NewMessageOpenOptions) => {
    if (!draftIsKnownEmpty) return
    if (options?.target !== undefined) writeDraftTarget(workspaceId, options.target)
    if (options?.type !== undefined) writeDraftType(workspaceId, options.type)
  })
  const open = useStableCallback((options?: NewMessageOpenOptions) => {
    prefill(options)
    if (expandHref) navigate(expandHref)
    else openCompose({ focusEditor: options?.focus })
  })
  return { href: expandHref, prefill, open }
}

interface NewMessageDraft {
  targetValue: string
  changeTarget: (value: string) => void
  type: NewMessageType
  changeType: (type: NewMessageType) => void
  recents: string[]
  selectedStream: CachedStream | undefined
}

function useNewMessageDraft(workspaceId: string, open: boolean): NewMessageDraft {
  const streams = useWorkspaceStreams(workspaceId)
  const recents = useMemo(() => readTargetMru(workspaceId), [workspaceId, open])

  const targetValue = useSyncExternalStore(subscribeDraftSettings, () => readDraftTarget(workspaceId))
  const type = useSyncExternalStore(subscribeDraftSettings, () => readDraftType(workspaceId))

  const changeTarget = useCallback((value: string) => writeDraftTarget(workspaceId, value), [workspaceId])
  const changeType = useCallback((next: NewMessageType) => writeDraftType(workspaceId, next), [workspaceId])

  const postableStreams = useMemo(() => streams.filter(isPostableStream), [streams])

  useEffect(() => {
    if (!targetValue || isNewStreamTarget(targetValue)) return
    if (streams.length > 0 && !postableStreams.some((s) => s.id === targetValue)) changeTarget("")
  }, [targetValue, postableStreams, streams.length, changeTarget])

  const selectedStream = useMemo<CachedStream | undefined>(
    () => postableStreams.find((s) => s.id === targetValue),
    [postableStreams, targetValue]
  )

  return { targetValue, changeTarget, type, changeType, recents, selectedStream }
}

function NewMessageHeaderControls({ workspaceId, draft }: { workspaceId: string; draft: NewMessageDraft }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <StreamTargetPicker
        workspaceId={workspaceId}
        value={draft.targetValue}
        onChange={draft.changeTarget}
        includeNewOptions
        recents={draft.recents}
      />
      {!isNewStreamTarget(draft.targetValue) && <NewMessageTypeSwitch value={draft.type} onChange={draft.changeType} />}
    </div>
  )
}

const TYPE_ITEM_CLASS = "h-7 [@media(pointer:coarse)]:h-9"

function NewMessageTypeSwitch({
  value,
  onChange,
}: {
  value: NewMessageType
  onChange: (type: NewMessageType) => void
}) {
  return (
    <ToggleGroup
      type="single"
      variant="segmented"
      size="sm"
      role="radiogroup"
      value={value}
      onValueChange={(next) => {
        if (next === "message" || next === "topic") onChange(next)
      }}
      aria-label="Message type"
    >
      <ToggleGroupItem value="message" title="Send into the stream" className={TYPE_ITEM_CLASS}>
        <MessageSquare aria-hidden="true" />
        <span>Message</span>
      </ToggleGroupItem>
      <ToggleGroupItem value="topic" title="Start a new conversation" className={TYPE_ITEM_CLASS}>
        <LayoutGrid aria-hidden="true" />
        <span>New topic</span>
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

function NewMessageBody({
  workspaceId,
  draft,
  focusRequest = 0,
  onClose,
  onPosted,
}: {
  workspaceId: string
  draft: NewMessageDraft
  focusRequest?: number
  onClose: () => void
  onPosted?: (conversationId?: string) => void
}) {
  const { targetValue, selectedStream } = draft
  const navigate = useNavigate()
  const { layout } = usePanel()
  const mainStreamId = useMatch("/w/:workspaceId/s/:streamId")?.params.streamId
  const { preferences } = usePreferences()
  const isOffline = useConnectionState() === "offline"
  const createPost = useCreateBoardPost(workspaceId)
  const scheduleMessage = useScheduleMessage(workspaceId)
  const streamId = selectedStream?.id ?? ""
  const { sendMessage } = useStreamOrDraft(workspaceId, streamId, !!selectedStream)
  const { planSend, dispatchCommand } = useComposerCommandSend(workspaceId, selectedStream?.id)
  const streamName = useStreamName(workspaceId, streamId)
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

  const composerRef = useRef<ComposerControlHandle | null>(null)
  useEffect(() => {
    if (focusRequest) composerRef.current?.focus()
  }, [focusRequest])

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

  const sendsMessage = draft.type === "message" && !isNewStreamTarget(targetValue)
  const canPost = composer.canSend && (sendsMessage ? !!selectedStream : !!targetValue && !createPost.isPending)

  const settleAndClose = async (target: BoardPostTarget, draftStuck: string): Promise<boolean> => {
    composer.setContent(EMPTY_DOC)
    try {
      await composer.resolveDraft()
    } catch {
      setError(draftStuck)
      return false
    }
    composer.clearAttachments()
    writeDraftTarget(workspaceId, "")
    writeDraftType(workspaceId, null)
    if (target.type === "stream") pushTargetMru(workspaceId, targetValue)
    onClose()
    return true
  }

  const confirmOutsideView = (label: string, sentTo: string, queued = false) => {
    if (sentTo === mainStreamId || panelIdsOf(layout).some((id) => streamOfPane(id) === sentTo)) return
    const name = streamName ?? "stream"
    const action = { label: "Open", onClick: () => navigate(`/w/${workspaceId}/s/${sentTo}`) }
    if (queued) toast.info(`Queued for ${name}`, { action })
    // INV-63-allow: the composer closed and no visible pane shows that stream, so nothing else shows the send.
    else toast.success(`${label} ${name}`, { action })
  }

  const handleSubmit = useStableCallback(async (editorContent?: JSONContent, options?: ComposerSubmitOptions) => {
    const target = targetForValue(targetValue)
    if (!target || !composer.canSend) return
    if (sendsMessage && !selectedStream) return
    clearPrivacyBlock()

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const liveContent = editorContent ?? composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)

    const sendPlan = selectedStream ? planSend(normalizedContent) : null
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
    try {
      let postedConversationId: string | undefined
      try {
        if (command) await dispatchCommand(command, null)
        else if (sendsMessage) await sendMessage({ ...payload, ...(enqueuePlan && { enqueue: true as const }) })
        else postedConversationId = await createPost.mutateAsync({ target, ...payload })
      } catch (err) {
        if (command) setError("Failed to queue command. Please try again.")
        else if (isPrivacyConfirmationError(err)) blockOnPrivacy(liveContent)
        else if (isGuestDmPolicyError(err)) setError(GUEST_DM_CLOSED_REASON)
        else if (sendsMessage) setError("Couldn't send the message. Please try again.")
        else setError("Couldn't post to the board. Please try again.")
        return
      }

      const draftStuck = command
        ? "Command queued, but the draft could not be updated."
        : "Message sent, but the draft could not be updated."
      if (!(await settleAndClose(target, draftStuck))) return
      const landsOutOfView = command ? !command.clientActionId : sendsMessage
      if (landsOutOfView) confirmOutsideView("Sent to", streamId, isOffline)
      else if (!command) onPosted?.(postedConversationId)
    } finally {
      composer.setIsSending(false)
    }
  })

  const handleSchedule = useStableCallback(async (when: Date, options?: ComposerSubmitOptions) => {
    const target = targetForValue(targetValue)
    if (!target || !selectedStream || !composer.canSend) return
    const plan = planSend(composer.content)
    if (plan && plan.kind !== "command") {
      setError(SCHEDULED_ENQUEUE_ERROR)
      return
    }
    setError(null)

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const normalizedContent = materializePendingAttachmentReferences(composer.content, pendingAttachments)
    const attachmentIds = extractUploadedAttachments(normalizedContent).map((a) => a.id)

    composer.setIsSending(true)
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
        setError(err instanceof Error ? err.message : "Could not schedule message")
        return
      }
      if (await settleAndClose(target, "Message scheduled, but the draft could not be updated.")) {
        confirmOutsideView("Scheduled for", selectedStream.id)
      }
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

  const placeholder =
    isOffline && sendsMessage ? "Type a message (sent when back online)" : placeholderFor(targetValue, sendsMessage)

  return (
    <>
      <div className="min-h-0 flex-1">
        <MessageComposer
          composerRef={composerRef}
          expanded
          onCollapse={onClose}
          content={composer.content}
          jumboEmojiPreview
          sendWarning={sendWarning}
          audienceByStreamId={audienceByStreamId}
          awaitSendWarning={awaitSendWarning}
          onContentChange={composer.handleContentChange}
          pendingAttachments={composer.pendingAttachments}
          onRemoveAttachment={composer.handleRemoveAttachment}
          onCancelAttachmentUpload={composer.handleCancelAttachmentUpload}
          contextRefs={composer.contextRefs}
          workspaceId={workspaceId}
          streamId={selectedStream?.id}
          commandStreamId={selectedStream?.id ?? null}
          fileInputRef={composer.fileInputRef}
          onFileSelect={composer.handleFileSelect}
          onFileUpload={composer.uploadFile}
          imageCount={composer.imageCount}
          onSubmit={handleSubmit}
          canSubmit={canPost}
          isSubmitting={composer.isSending}
          hasFailed={composer.hasFailed}
          placeholder={placeholder}
          messageSendMode={preferences?.messageSendMode ?? "enter"}
          scopeId={NEW_MESSAGE_DRAFT_KEY}
          streamContext={streamContext}
          onStashDraft={stash.handleStashDraft}
          stashedDrafts={{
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
          }}
          scheduledMessagesTrigger={scheduleProps ? <ScheduledMessagesPicker {...scheduleProps} /> : undefined}
          scheduledMessagesTriggerFab={
            scheduleProps ? <ScheduledMessagesPicker {...scheduleProps} size="fab" /> : undefined
          }
        />
      </div>
      {error && <p className="shrink-0 px-4 pb-3 text-sm text-destructive">{error}</p>}
    </>
  )
}

const TOPIC_ENQUEUE_ERROR = "New topics can't use /enqueue."

function placeholderFor(targetValue: string, sendsMessage: boolean): string {
  if (!targetValue) return "Pick where to post, then write…"
  return sendsMessage ? "Write a message…" : "Write a post…"
}
