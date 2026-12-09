import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { type JSONContent } from "@threahq/types"
import { MessageComposer, StreamTargetPicker } from "@/components/composer"
import { OverlayComposerShell } from "@/components/composer/overlay-composer-shell"
import { useComposePaneLinks } from "@/components/composer/compose-pane"
import { PaneHeader } from "@/components/panes"
import { SidePanel, SidePanelContent } from "@/components/ui/side-panel"
import { createComposePanelId, usePanel, useRevealReady } from "@/contexts"
import { useDraftComposer } from "@/hooks"
import { useMentionStreamContext } from "@/hooks/use-mentionables"
import { useCreateBoardPost } from "@/hooks/use-conversations"
import { useWorkspaceStreams, type CachedStream } from "@/stores/workspace-store"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { extractUploadedAttachments, materializePendingAttachmentReferences } from "@/components/timeline/message-input"
import { isPostableStream, targetForValue, NEW_SCRATCHPAD, NEW_QUICK_NOTE } from "@/lib/board-post-target"
import { readTargetMru, pushTargetMru, readDraftTarget, writeDraftTarget } from "@/lib/board-target-store"
import { BOARD_NEW_POST_DRAFT_KEY } from "@/lib/board/draft-keys"
import { notifyComposePosted, openCompose } from "@/stores/compose-overlay-store"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"

export interface BoardOverlayComposerProps {
  workspaceId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onPosted?: (conversationId?: string) => void
  defaultTarget?: string
}

export function BoardOverlayComposer({
  workspaceId,
  open,
  onOpenChange,
  onPosted,
  defaultTarget,
}: BoardOverlayComposerProps) {
  const { targetValue, changeTarget, recents, selectedStream } = useBoardPostTarget(workspaceId, open, defaultTarget)

  return (
    <OverlayComposerShell
      open={open}
      onOpenChange={onOpenChange}
      title="New post"
      header={
        <StreamTargetPicker
          workspaceId={workspaceId}
          value={targetValue}
          onChange={changeTarget}
          includeNewOptions
          recents={recents}
        />
      }
    >
      <BoardPostComposer
        workspaceId={workspaceId}
        targetValue={targetValue}
        selectedStream={selectedStream}
        onClose={() => onOpenChange(false)}
        onPosted={onPosted}
      />
    </OverlayComposerShell>
  )
}

function useBoardPostTarget(workspaceId: string, open: boolean, defaultTarget?: string) {
  const streams = useWorkspaceStreams(workspaceId)

  const recents = useMemo(() => readTargetMru(workspaceId), [workspaceId, open])

  const [targetValue, setTargetValue] = useState(() => defaultTarget ?? readDraftTarget(workspaceId))

  const changeTarget = useCallback(
    (value: string) => {
      setTargetValue(value)
      writeDraftTarget(workspaceId, value)
    },
    [workspaceId]
  )

  useEffect(() => {
    if (open && defaultTarget) changeTarget(defaultTarget)
  }, [open, defaultTarget, changeTarget])

  const prevOpenRef = useRef(open)
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current
    prevOpenRef.current = open
    if (justOpened && !defaultTarget) {
      setTargetValue(readDraftTarget(workspaceId))
    }
  }, [open, defaultTarget, workspaceId])

  const postableStreams = useMemo(() => streams.filter(isPostableStream), [streams])

  useEffect(() => {
    if (!targetValue || targetValue === NEW_SCRATCHPAD || targetValue === NEW_QUICK_NOTE) return
    if (streams.length > 0 && !postableStreams.some((s) => s.id === targetValue)) changeTarget("")
  }, [targetValue, postableStreams, streams.length, changeTarget])

  const selectedStream = useMemo<CachedStream | undefined>(
    () => postableStreams.find((s) => s.id === targetValue),
    [postableStreams, targetValue]
  )

  return { targetValue, changeTarget, recents, selectedStream }
}

function BoardPostComposer({
  workspaceId,
  targetValue,
  selectedStream,
  onClose,
  onPosted,
}: {
  workspaceId: string
  targetValue: string
  selectedStream: CachedStream | undefined
  onClose: () => void
  onPosted?: (conversationId?: string) => void
}) {
  const createPost = useCreateBoardPost(workspaceId)
  const streamContext = useMentionStreamContext(workspaceId, selectedStream)
  const composer = useDraftComposer({
    workspaceId,
    draftKey: BOARD_NEW_POST_DRAFT_KEY,
    scopeId: BOARD_NEW_POST_DRAFT_KEY,
  })

  const canPost = composer.canSend && !!targetValue && !createPost.isPending

  const handleSubmit = async (editorContent?: JSONContent) => {
    const target = targetForValue(targetValue)
    if (!target || !composer.canSend) return

    const pendingAttachments = composer.getPendingAttachmentsSnapshot()
    const liveContent = editorContent ?? composer.content
    const normalizedContent = materializePendingAttachmentReferences(liveContent, pendingAttachments)
    const uploadedAttachments = extractUploadedAttachments(normalizedContent)
    const attachmentIds = uploadedAttachments.map((a) => a.id)

    composer.setIsSending(true)
    try {
      const postedConversationId = await createPost.mutateAsync({
        target,
        contentJson: normalizedContent,
        attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
        attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
      })
      composer.setContent(EMPTY_DOC)
      await composer.resolveDraft()
      composer.clearAttachments()
      writeDraftTarget(workspaceId, "")
      if (target.type === "stream") pushTargetMru(workspaceId, targetValue)
      onClose()
      onPosted?.(postedConversationId)
    } catch {
      toast.error("Couldn't post to the board. Please try again.")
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
      placeholder={targetValue ? "Write a post…" : "Pick where to post, then write…"}
      scopeId={BOARD_NEW_POST_DRAFT_KEY}
      streamContext={streamContext}
    />
  )
}

export function BoardNewPostPanel({ workspaceId, className }: { workspaceId: string; className?: string }) {
  const { closeTab } = usePanel()
  const { targetValue, changeTarget, recents, selectedStream } = useBoardPostTarget(workspaceId, true)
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
        name="New post"
        title={<span className="truncate font-medium">New post</span>}
      >
        <StreamTargetPicker
          workspaceId={workspaceId}
          value={targetValue}
          onChange={changeTarget}
          includeNewOptions
          recents={recents}
        />
      </PaneHeader>
      <SidePanelContent className="flex flex-col">
        <BoardPostComposer
          workspaceId={workspaceId}
          targetValue={targetValue}
          selectedStream={selectedStream}
          onClose={() => closeTab(createComposePanelId(BOARD_NEW_POST_DRAFT_KEY))}
          onPosted={(conversationId) => {
            posted.current = { conversationId }
          }}
        />
      </SidePanelContent>
    </SidePanel>
  )
}

export function useNewPost(): { href: string | undefined; open: () => void } {
  const { expandHref } = useComposePaneLinks(BOARD_NEW_POST_DRAFT_KEY, !useIsMobileOrCoarse())
  const navigate = useNavigate()
  const open = useStableCallback(() => (expandHref ? navigate(expandHref) : openCompose()))
  return { href: expandHref, open }
}
