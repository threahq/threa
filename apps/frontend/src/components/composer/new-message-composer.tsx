import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { LayoutGrid, MessageSquare } from "lucide-react"
import { type JSONContent } from "@threahq/types"
import { MessageComposer, StreamTargetPicker } from "@/components/composer"
import { OverlayComposerShell } from "@/components/composer/overlay-composer-shell"
import { useComposePaneLinks } from "@/components/composer/compose-pane"
import { PaneHeader } from "@/components/panes"
import { SidePanel, SidePanelContent } from "@/components/ui/side-panel"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { createComposePanelId, usePanel, useRevealReady } from "@/contexts"
import { useDraftComposer, useStreamName, useStreamOrDraft } from "@/hooks"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { useCreateBoardPost } from "@/hooks/use-conversations"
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
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"

export interface NewMessageOpenOptions {
  target?: string
  type?: NewMessageType
}

interface NewMessageOverlayProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onPosted?: (conversationId?: string) => void
}

export function NewMessageOverlay({ workspaceId, open, onOpenChange, onPosted }: NewMessageOverlayProps) {
  const draft = useNewMessageDraft(workspaceId, open)

  return (
    <OverlayComposerShell
      open={open}
      onOpenChange={onOpenChange}
      title="New message"
      header={<NewMessageHeaderControls workspaceId={workspaceId} draft={draft} />}
    >
      <NewMessageBody workspaceId={workspaceId} draft={draft} onClose={() => onOpenChange(false)} onPosted={onPosted} />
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

/**
 * The one owner of how "New message" opens: the focused compose pane when panes are available
 * (fine pointer, no aside covering them), the sheet otherwise. `options` seed the target and type
 * only while the draft is empty — an unfinished draft keeps its own.
 */
export function useNewMessage(workspaceId: string): {
  href: string | undefined
  prefill: (options?: NewMessageOpenOptions) => void
  open: (options?: NewMessageOpenOptions) => void
} {
  const { expandHref } = useComposePaneLinks(NEW_MESSAGE_DRAFT_KEY, !useIsMobileOrCoarse())
  const navigate = useNavigate()
  const draftsReady = useBoardDraftsReady(workspaceId)
  const hasDraft = useScopeDraftPreview(workspaceId, NEW_MESSAGE_DRAFT_KEY) !== null
  // Until the drafts index resolves we can't tell, so the persisted draft settings win.
  const draftIsEmpty = draftsReady && !hasDraft

  const prefill = useStableCallback((options?: NewMessageOpenOptions) => {
    if (!draftIsEmpty) return
    if (options?.target !== undefined) writeDraftTarget(workspaceId, options.target)
    if (options?.type !== undefined) writeDraftType(workspaceId, options.type)
  })
  const open = useStableCallback((options?: NewMessageOpenOptions) => {
    prefill(options)
    if (expandHref) navigate(expandHref)
    else openCompose()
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
      size="sm"
      role="radiogroup"
      variant="segmented"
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
  onClose,
  onPosted,
}: {
  workspaceId: string
  draft: NewMessageDraft
  onClose: () => void
  onPosted?: (conversationId?: string) => void
}) {
  const { targetValue, selectedStream } = draft
  const navigate = useNavigate()
  const createPost = useCreateBoardPost(workspaceId)
  const streamId = selectedStream?.id ?? ""
  const { sendMessage } = useStreamOrDraft(workspaceId, streamId, !!selectedStream)
  const streamName = useStreamName(workspaceId, streamId)
  const streamContext = useMentionStreamContext(workspaceId, selectedStream)
  const composer = useDraftComposer({
    workspaceId,
    draftKey: NEW_MESSAGE_DRAFT_KEY,
    scopeId: NEW_MESSAGE_DRAFT_KEY,
  })

  const sendsMessage = draft.type === "message" && !isNewStreamTarget(targetValue)
  const canPost = composer.canSend && (sendsMessage ? !!selectedStream : !!targetValue && !createPost.isPending)

  const handleSubmit = async (editorContent?: JSONContent) => {
    const target = targetForValue(targetValue)
    if (!target || !composer.canSend) return
    if (sendsMessage && !selectedStream) return

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const liveContent = editorContent ?? composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)
    const uploadedAttachments = extractUploadedAttachments(normalizedContent)
    const attachmentIds = uploadedAttachments.map((a) => a.id)
    const payload = {
      contentJson: normalizedContent,
      attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
      attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
    }

    composer.setIsSending(true)
    try {
      let postedConversationId: string | undefined
      if (sendsMessage) await sendMessage(payload)
      else postedConversationId = await createPost.mutateAsync({ target, ...payload })
      composer.setContent(EMPTY_DOC)
      await composer.resolveDraft()
      composer.clearAttachments()
      writeDraftTarget(workspaceId, "")
      writeDraftType(workspaceId, null)
      if (target.type === "stream") pushTargetMru(workspaceId, targetValue)
      onClose()
      if (sendsMessage) {
        const sentTo = streamId
        // INV-63-allow: the composer closed and the user isn't looking at that stream, so nothing else shows the send.
        toast.success(`Sent to ${streamName ?? "stream"}`, {
          action: { label: "Open", onClick: () => navigate(`/w/${workspaceId}/s/${sentTo}`) },
        })
      } else {
        onPosted?.(postedConversationId)
      }
    } catch {
      toast.error(
        sendsMessage ? "Couldn't send the message. Please try again." : "Couldn't post to the board. Please try again."
      )
    } finally {
      composer.setIsSending(false)
    }
  }

  return (
    <MessageComposer
      expanded
      onCollapse={onClose}
      content={composer.content}
      onContentChange={composer.handleContentChange}
      pendingAttachments={composer.pendingAttachments}
      onRemoveAttachment={composer.handleRemoveAttachment}
      onCancelAttachmentUpload={composer.handleCancelAttachmentUpload}
      workspaceId={workspaceId}
      streamId={selectedStream?.id}
      commandStreamId={null}
      fileInputRef={composer.fileInputRef}
      onFileSelect={composer.handleFileSelect}
      onFileUpload={composer.uploadFile}
      imageCount={composer.imageCount}
      onSubmit={handleSubmit}
      canSubmit={canPost}
      isSubmitting={composer.isSending}
      hasFailed={composer.hasFailed}
      placeholder={placeholderFor(targetValue, sendsMessage)}
      scopeId={NEW_MESSAGE_DRAFT_KEY}
      streamContext={streamContext}
    />
  )
}

function placeholderFor(targetValue: string, sendsMessage: boolean): string {
  if (!targetValue) return "Pick where to post, then write…"
  return sendsMessage ? "Write a message…" : "Write a post…"
}
