import { useSearchParams } from "react-router-dom"
import { useContext, useMemo, useCallback, useEffect, useState, useRef } from "react"
import { createPortal } from "react-dom"
import { useQuery } from "@tanstack/react-query"
import { MessageSquare } from "lucide-react"
import { SidePanel, SidePanelTitle, SidePanelContent } from "@/components/ui/side-panel"
import {
  useStreamBootstrap,
  useThreadAnchorEvent,
  useDraftComposer,
  restoreUnsentAheadOfTyped,
  getDraftMessageKey,
  useThreadAncestors,
  useQueueDraftMessage,
  useComposerHeightPublish,
  useStashComposer,
  useDecryptedDraftPreviews,
  useStashedDraftOrigins,
  useWorkspaceUserId,
  useExternalThreadDraftPromotion,
  useVisibleStreams,
} from "@/hooks"
import { streamHydrationFallback } from "@/sync/bootstrap-contract"
import { usePanel, isDraftPanel, parseDraftPanel, useSidebar, useRevealReady } from "@/contexts"
import { useStreamEvents } from "@/stores/stream-store"
import { useWorkspaceStreams } from "@/stores/workspace-store"
import { onDraftPromoted } from "@/lib/draft-promotions"
import {
  EventList,
  groupTimelineItems,
  materializePendingAttachmentReferences,
  extractUploadedAttachments,
} from "@/components/timeline"
import { AsideCoversPanesContext } from "@/components/aside/aside-presentation"
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle, EmptyDescription } from "@/components/ui/empty"
import { FloatingComposerShell, MessageComposer } from "@/components/composer"
import type { ComposerSubmitOptions, MessageComposerProps } from "@/components/composer"
import { ComposerEncryptionNotice } from "@/components/encryption/stream-encryption-affordance"
import { EMPTY_DOC } from "@/lib/prosemirror-utils"
import { referenceAudienceTargetFor, useReferenceAudience } from "@/hooks/use-reference-audience"
import { ThreadParentEvent } from "./thread-parent-event"
import { DocBlockQuote } from "@/components/docs/doc-block-quote"
import { docKeys, docsApi } from "@/api/docs"
import { matchesDeepLinkTarget, splitThreadAnchor } from "@/lib/stream-links"
import { ResponsiveBreadcrumbs } from "./responsive-breadcrumbs"
import { StreamTypes, type JSONContent } from "@threahq/types"
import { useMentionStreamContext, type MentionStreamContext } from "@/hooks/use-mentionables"
import { PaneHeader, usePaneCovered } from "@/components/panes"
import { StreamPane } from "@/components/panes/stream-pane"
import { isServerStreamId } from "@/lib/stream-ids"
import { cn } from "@/lib/utils"

interface StreamPanelProps {
  workspaceId: string
  className?: string
}

export function StreamPanel({ workspaceId, className }: StreamPanelProps) {
  const { isMobile } = useSidebar()
  const [searchParams] = useSearchParams()
  const covered = usePaneCovered()
  const { panelId, openPanel, ownsCover, inFirstColumn } = usePanel()
  const offersContext = !useContext(AsideCoversPanesContext)
  useVisibleStreams(workspaceId, !covered && panelId && isServerStreamId(panelId) ? [panelId] : [])
  const [focusPromotedComposer, setFocusPromotedComposer] = useState(false)
  const handlePromoted = useCallback(
    (realStreamId: string, focusComposer: boolean) => {
      setFocusPromotedComposer(focusComposer)
      openPanel(realStreamId, { replace: true })
    },
    [openPanel]
  )

  if (!panelId) return null

  if (isDraftPanel(panelId)) {
    return (
      <DraftThreadPanel workspaceId={workspaceId} panelId={panelId} onPromoted={handlePromoted} className={className} />
    )
  }

  return (
    <StreamPane
      workspaceId={workspaceId}
      streamId={panelId}
      highlightMessageId={ownsCover && !covered ? searchParams.get("m") : null}
      autoFocus={!isMobile || focusPromotedComposer}
      offersContext={offersContext}
      className={cn(!inFirstColumn && "sm:border-l", "bg-background", className)}
    />
  )
}

interface DraftThreadPanelProps {
  workspaceId: string
  panelId: string
  onPromoted: (realStreamId: string, focusComposer: boolean) => void
  className?: string
}

function DraftThreadPanel({ workspaceId, panelId, onPromoted, className }: DraftThreadPanelProps) {
  const { isMobile } = useSidebar()
  const covered = usePaneCovered()
  const { getNavigateUrl } = usePanel()
  const { queueDraftMessage, currentUserId } = useQueueDraftMessage(workspaceId)
  useRevealReady(true)
  const draftInfo = parseDraftPanel(panelId)
  const { blockId: blockAnchorId, eventAnchorId } = splitThreadAnchor(draftInfo?.anchorId)
  const idbStreams = useWorkspaceStreams(workspaceId)
  const currentWorkspaceUserId = useWorkspaceUserId(workspaceId)

  const idbParentStream = useMemo(
    () => (draftInfo ? idbStreams.find((candidate) => candidate.id === draftInfo.parentStreamId) : undefined),
    [draftInfo, idbStreams]
  )
  const parentCachedEvents = useStreamEvents(workspaceId, draftInfo?.parentStreamId)
  const draftThreadPendingEvents = useStreamEvents(workspaceId, panelId)
  const hasDraftThreadPendingEvents = !!draftThreadPendingEvents && draftThreadPendingEvents.length > 0
  const draftThreadTimelineItems = useMemo(
    () =>
      hasDraftThreadPendingEvents
        ? groupTimelineItems(draftThreadPendingEvents!, currentWorkspaceUserId ?? undefined)
        : [],
    [hasDraftThreadPendingEvents, draftThreadPendingEvents, currentWorkspaceUserId]
  )
  const draftReplyCount = hasDraftThreadPendingEvents
    ? draftThreadPendingEvents!.filter((e) => e.eventType === "message_created").length
    : 0
  const cachedAnchorEvent = useMemo(() => {
    if (!eventAnchorId || !parentCachedEvents) return null
    return parentCachedEvents.find((event) => matchesDeepLinkTarget(event, eventAnchorId))
  }, [eventAnchorId, parentCachedEvents])
  const { data: parentBootstrap } = useStreamBootstrap(workspaceId, draftInfo?.parentStreamId ?? "", {
    enabled: !!draftInfo && (!idbParentStream || (!blockAnchorId && !cachedAnchorEvent)),
    select: streamHydrationFallback(["stream", "events"]),
  })

  const parentStream = idbParentStream ?? parentBootstrap?.stream
  const { ancestors } = useThreadAncestors(
    workspaceId,
    parentStream?.id ?? "",
    parentStream?.parentStreamId ?? null,
    parentStream?.rootStreamId ?? null
  )

  const localAnchorEvent = useMemo(() => {
    if (cachedAnchorEvent) return cachedAnchorEvent
    if (!eventAnchorId) return null
    return parentBootstrap?.events.find((event) => matchesDeepLinkTarget(event, eventAnchorId)) ?? null
  }, [cachedAnchorEvent, parentBootstrap?.events, eventAnchorId])
  const { event: anchorEvent } = useThreadAnchorEvent(
    workspaceId,
    draftInfo?.parentStreamId,
    eventAnchorId,
    localAnchorEvent
  )

  const [ownReplyQueued, setOwnReplyQueued] = useState(false)
  const { data: docThreads } = useQuery({
    queryKey: docKeys.threads(workspaceId, draftInfo?.parentStreamId ?? ""),
    queryFn: () => docsApi.listThreads(workspaceId, draftInfo!.parentStreamId),
    enabled: !!blockAnchorId,
  })
  const externalThreadId = useMemo(() => {
    if (ownReplyQueued) return null
    if (blockAnchorId) return docThreads?.threads.find((thread) => thread.blockId === blockAnchorId)?.threadId ?? null
    if (!anchorEvent) return null
    const threadId = (anchorEvent.payload as { threadId?: string }).threadId ?? null
    return threadId && !isDraftPanel(threadId) ? threadId : null
  }, [anchorEvent, blockAnchorId, docThreads, ownReplyQueued])

  const draftKey = draftInfo ? getDraftMessageKey({ type: "thread", anchorId: draftInfo.anchorId }) : ""
  const e2eRoot = parentStream?.e2eEnabled ? (parentStream.rootStreamId ?? parentStream.id) : undefined
  const composer = useDraftComposer({
    workspaceId,
    draftKey,
    scopeId: draftInfo?.anchorId ?? "",
    e2eStreamId: e2eRoot,
  })
  const composerRef = useRef(composer)
  composerRef.current = composer
  const audienceTarget = draftInfo ? referenceAudienceTargetFor(draftInfo.parentStreamId, parentStream) : null
  const { sendWarning, audienceByStreamId, awaitSendWarning } = useReferenceAudience({
    workspaceId,
    target: audienceTarget,
    content: composer.content,
  })
  useExternalThreadDraftPromotion({
    workspaceId,
    isDraft: true,
    anchorId: draftInfo?.anchorId,
    externalThreadId,
    flushDraft: composer.flushDraft,
    setIsSending: composer.setIsSending,
    onPromoted: (realStreamId: string) => onPromoted(realStreamId, false),
  })

  const stashScope = draftKey || undefined
  const stash = useStashComposer(composer, workspaceId, stashScope)
  const stashPreviewInputs = useMemo(
    () => stash.drafts.map((draft) => ({ draft, rootStreamId: e2eRoot })),
    [stash.drafts, e2eRoot]
  )
  const stashPreviews = useDecryptedDraftPreviews(workspaceId, stashPreviewInputs)
  const stashOrigins = useStashedDraftOrigins(workspaceId, stash.originByDraftId)

  const stashedDrafts = stashScope
    ? {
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
      }
    : undefined

  let replyPlaceholder = "Write your reply..."
  if (composer.decryptFailed) replyPlaceholder = "Couldn't decrypt your saved draft"
  else if (composer.isDecrypting) replyPlaceholder = "Decrypting your draft…"

  const [draftExpanded, setDraftExpanded] = useState(false)
  const draftExpandedRef = useRef<HTMLDivElement>(null)
  const draftPortalTargetRef = useRef<HTMLElement | null>(null)

  const setDraftPortalTarget = useCallback((el: HTMLElement | null) => {
    draftPortalTargetRef.current = el
  }, [])

  const draftScrollRef = useRef<HTMLDivElement | null>(null)
  const handleDraftComposerHeightChange = useCallback((_px: number, opts: { initial: boolean }) => {
    const scroller = draftScrollRef.current
    if (!scroller) return
    const rePin = () => {
      if (opts.initial || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 10) {
        scroller.scrollTop = scroller.scrollHeight
      }
    }
    if (opts.initial) {
      rePin()
    } else {
      requestAnimationFrame(rePin)
    }
  }, [])
  const draftComposerRef = useComposerHeightPublish({
    active: !draftExpanded,
    onHeightChange: handleDraftComposerHeightChange,
  })

  useEffect(() => {
    if (isMobile) setDraftExpanded(false)
  }, [isMobile])

  useEffect(() => {
    if (!draftExpanded || covered) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key !== "Escape") return

      const expandedElement = draftExpandedRef.current
      if (!expandedElement) return

      const activeElement = document.activeElement as HTMLElement | null
      const focusedEditor = activeElement?.closest<HTMLElement>('[contenteditable="true"]')
      if (focusedEditor && expandedElement.contains(focusedEditor)) return

      e.preventDefault()
      setDraftExpanded(false)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [draftExpanded, covered])

  const handleDraftExpand = useCallback(() => {
    if (!draftPortalTargetRef.current) {
      console.warn("DraftThreadPanel: draft portal target not available — expand disabled")
      return
    }
    setDraftExpanded(true)
  }, [])
  const handleDraftCollapse = useCallback(() => setDraftExpanded(false), [])

  const parentMentionContext = useMentionStreamContext(workspaceId, parentStream)
  const draftStreamContext = useMemo<MentionStreamContext | undefined>(() => {
    if (!parentStream || !parentMentionContext) return undefined
    const rootType = parentStream.rootStreamId
      ? ancestors.find((a) => a.id === parentStream.rootStreamId)?.type
      : parentStream.type
    if (parentStream.rootStreamId && rootType === undefined) return undefined
    return { ...parentMentionContext, streamType: StreamTypes.THREAD, rootStreamType: rootType }
  }, [parentStream, ancestors, parentMentionContext])

  useEffect(() => {
    return onDraftPromoted((promotion) => {
      if (promotion.draftId === panelId && promotion.workspaceId === workspaceId) {
        onPromoted(promotion.realStreamId, draftPortalTargetRef.current?.contains(document.activeElement) === true)
      }
    })
  }, [panelId, workspaceId, onPromoted])

  const handleSubmit = useCallback(
    async (_content?: JSONContent, options?: ComposerSubmitOptions) => {
      if (!draftInfo || !composer.canSend || !currentUserId) return
      if (!parentStream) return

      composer.setIsSending(true)
      const pendingAttachments = composer.getPendingAttachmentsSnapshot()

      const contentJson = materializePendingAttachmentReferences(composer.content, pendingAttachments)

      const attachments = extractUploadedAttachments(contentJson)
      const attachmentIds = attachments.map((a) => a.id)

      setDraftExpanded(false)
      setOwnReplyQueued(true)

      try {
        composer.setContent(EMPTY_DOC)
        composer.clearAttachments()

        const rootStreamId = parentStream.rootStreamId ?? parentStream.id
        const e2e =
          parentStream.e2eEnabled === true
            ? { rootStreamId, hasActors: (parentStream.e2eActors?.length ?? 0) > 0 }
            : undefined

        await queueDraftMessage(
          {
            contentJson,
            attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
            attachments: attachments.length > 0 ? attachments : undefined,
            confirmedPrivacyWarning: options?.confirmedPrivacyWarning,
          },
          {
            workspaceId,
            streamId: panelId,
            streamCreation: {
              type: StreamTypes.THREAD,
              parentStreamId: draftInfo.parentStreamId,
              parentAnchorId: draftInfo.anchorId,
            },
            draftId: panelId,
            e2e,
          }
        )

        try {
          await composer.resolveDraft({ content: contentJson, attachmentIds })
        } catch (err) {
          console.error("Failed to resolve draft after queueing thread reply", err)
        }
      } catch {
        composerRef.current.setContent(restoreUnsentAheadOfTyped([contentJson], composerRef.current.content))
        setOwnReplyQueued(false)
      } finally {
        composer.setIsSending(false)
      }
    },
    [draftInfo, composer, currentUserId, panelId, workspaceId, queueDraftMessage, parentStream]
  )

  const fullChain = useMemo(() => {
    if (!draftInfo || !parentStream) return []

    const parentItem = {
      id: draftInfo.parentStreamId,
      displayName: parentStream.displayName,
      slug: parentStream.slug,
      type: parentStream.type,
      parentStreamId: parentStream.parentStreamId,
    }

    return [...ancestors, parentItem]
  }, [ancestors, draftInfo, parentStream])

  if (!draftInfo) return null

  const draftComposerProps = {
    content: composer.content,
    jumboEmojiPreview: true,
    sendWarning,
    audienceByStreamId,
    awaitSendWarning,
    onContentChange: composer.handleContentChange,
    pendingAttachments: composer.pendingAttachments,
    onRemoveAttachment: composer.handleRemoveAttachment,
    onCancelAttachmentUpload: composer.handleCancelAttachmentUpload,
    fileInputRef: composer.fileInputRef,
    onFileSelect: composer.handleFileSelect,
    onFileUpload: composer.uploadFile,
    imageCount: composer.imageCount,
    onSubmit: handleSubmit,
    canSubmit: composer.canSend,
    isSubmitting: composer.isSending,
    hasFailed: composer.hasFailed,
    submitLabel: "Reply",
    submittingLabel: "Creating...",
    placeholder: replyPlaceholder,
    workspaceId,
    scopeId: panelId,
    memoAnchorStreamId: draftInfo.parentStreamId,
    streamContext: draftStreamContext,
    onStashDraft: stash.handleStashDraft,
    stashedDrafts,
  } satisfies Partial<MessageComposerProps>

  return (
    <SidePanel className={className} data-editor-zone="panel">
      <PaneHeader
        workspaceId={workspaceId}
        name="New thread"
        title={
          parentStream ? (
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden pr-2">
              <ResponsiveBreadcrumbs
                ancestors={fullChain}
                currentLabel="New thread"
                getNavigationUrl={getNavigateUrl}
              />
            </div>
          ) : (
            <SidePanelTitle className="flex-1">Stream</SidePanelTitle>
          )
        }
      />

      <SidePanelContent className="relative flex flex-col" data-editor-zone="panel" ref={setDraftPortalTarget}>
        {draftExpanded &&
          draftPortalTargetRef.current &&
          createPortal(
            <div ref={draftExpandedRef} className="absolute inset-0 z-30 bg-background">
              <MessageComposer {...draftComposerProps} expanded onCollapse={handleDraftCollapse} autoFocus />
            </div>,
            draftPortalTargetRef.current
          )}
        <div
          ref={draftScrollRef}
          className={
            draftExpanded
              ? "hidden flex-1 flex-col [scrollbar-gutter:stable] overflow-y-auto"
              : "flex flex-1 flex-col [scrollbar-gutter:stable] overflow-y-auto"
          }
          style={{ paddingBottom: "var(--composer-height, 0px)" }}
        >
          {blockAnchorId && (
            <DocBlockQuote
              workspaceId={workspaceId}
              docId={draftInfo.parentStreamId}
              blockId={blockAnchorId}
              replyCount={draftReplyCount}
            />
          )}
          {anchorEvent && (
            <ThreadParentEvent
              event={anchorEvent}
              workspaceId={workspaceId}
              streamId={draftInfo.parentStreamId}
              replyCount={draftReplyCount}
            />
          )}
          {hasDraftThreadPendingEvents ? (
            <EventList
              timelineItems={draftThreadTimelineItems}
              isLoading={false}
              workspaceId={workspaceId}
              streamId={panelId}
            />
          ) : (
            <Empty className="min-h-[16rem] flex-none border-0">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MessageSquare />
                </EmptyMedia>
                <EmptyTitle>Start a new thread</EmptyTitle>
                <EmptyDescription>Write your reply below to create this thread.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
        <FloatingComposerShell ref={draftComposerRef} hidden={draftExpanded}>
          <ComposerEncryptionNotice workspaceId={workspaceId} encrypted={!!e2eRoot} streamId={e2eRoot} />
          {!draftExpanded && (
            <MessageComposer {...draftComposerProps} autoFocus={!isMobile} onExpandClick={handleDraftExpand} />
          )}
        </FloatingComposerShell>
      </SidePanelContent>
    </SidePanel>
  )
}
