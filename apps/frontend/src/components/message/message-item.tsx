import { useCallback, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { toast } from "sonner"
import { Quote, Check, FolderInput } from "@/components/icons"
import {
  isAsideHostType,
  LabelableResourceTypes,
  type AttachmentSummary,
  type AuthorType,
  type LinkPreviewSummary,
  type MemoEmbedSummary,
  type StreamType,
} from "@threahq/types"
import { ActorAvatar } from "@/components/actor-avatar"
import { actorRowTheme } from "@/components/message/actor-row-theme"
import {
  MESSAGE_ROW_CONTINUATION_PADDING,
  MESSAGE_ROW_HEAD_PADDING,
  messageRowToolbarClassName,
} from "@/components/message/message-row-layout"
import { RelativeTime } from "@/components/relative-time"
import { MarkdownContent, AttachmentProvider } from "@/components/ui/markdown-content"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CollapsibleBody, useCollapsibleProbe, useMessageCollapseSettings } from "@/lib/markdown/collapsible-body"
import { MarkdownBlockProvider } from "@/lib/markdown/markdown-block-context"
import { LinkPreviewProvider } from "@/lib/markdown/link-preview-context"
import { AttachmentList } from "@/components/timeline/attachment-list"
import { LinkPreviewList } from "@/components/timeline/link-preview-list"
import { MemoPreviewList } from "@/components/timeline/memo-preview-list"
import { GiphyPreviewList } from "@/components/timeline/giphy-preview-list"
import { MessageReactions } from "@/components/timeline/message-reactions"
import { MessageContextMenu } from "@/components/timeline/message-context-menu"
import { MessageActionDrawer } from "@/components/timeline/message-action-drawer"
import { ReactionEmojiPicker } from "@/components/timeline/reaction-emoji-picker"
import { SaveMessageButton } from "@/components/timeline/save-message-button"
import { MessageEditForm } from "@/components/timeline/message-edit-form"
import { DeleteMessageDialog } from "@/components/timeline/delete-message-dialog"
import { EditedIndicator } from "@/components/timeline/edited-indicator"
import { MessageHistoryDialog } from "@/components/timeline/message-history-dialog"
import { ReminderPickerSheet } from "@/components/timeline/reminder-picker-sheet"
import { ShareMessageModal } from "@/components/share/share-message-modal"
import { containsCodeBlock, type MessageActionContext } from "@/components/timeline/message-actions"
import { useConversationRowRead } from "@/components/message/conversation-read-context"
import { useQuoteReply } from "@/components/timeline/quote-reply-context"
import { useMessageReactions, reactionShortcodes } from "@/hooks/use-message-reactions"
import { stripShortcodeColons } from "@/lib/emoji-picker"
import { LabelStack } from "@/components/labels/label-stack"
import { LabelPicker } from "@/components/labels/label-picker"
import { useUserProfile } from "@/components/user-profile"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { useMentionType } from "@/lib/markdown/mention-context"
import { useChannelUrl } from "@/lib/markdown/channel-link-context"
import { useInputMode } from "@/hooks/use-input-mode"
import { useDeleteMessage } from "@/hooks/use-delete-message"
import { useOpenAside } from "@/hooks/use-open-aside"
import { useSettleConversationMessage } from "@/hooks/use-conversations"
import { useSavedForMessage, useSaveMessage, useDeleteSaved } from "@/hooks/use-saved"
import { parseMarkdown } from "@threahq/prosemirror"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useLongPress } from "@/hooks/use-long-press"
import { useSwipeAction } from "@/hooks/use-swipe-action"
import { SwipeReveal } from "./swipe-reveal"
import { useStreamFromStore } from "@/stores/stream-store"
import { streamFallbackLabel } from "@/lib/streams"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import { cn } from "@/lib/utils"

function viewInStreamLabel(type: StreamType | undefined): string {
  return type ? `View in ${streamFallbackLabel(type, "noun")}` : "Go to message"
}

export interface RenderableMessage {
  id: string
  streamId?: string
  sequence?: string
  authorId: string
  authorType: AuthorType
  contentMarkdown: string
  reactions: Record<string, string[]>
  createdAt: string | Date
  editedAt?: string | null
  attachments?: AttachmentSummary[]
  memoEmbeds?: MemoEmbedSummary[]
  linkPreviews?: LinkPreviewSummary[]
  deletedAt?: string | null
  settling?: boolean
}

interface MessageItemProps {
  workspaceId: string
  streamId: string
  message: RenderableMessage
  authorName: string
  currentUserId: string | null
  continuation?: boolean
  streamLabel?: { name: string; type: StreamType }
  conversationId?: string
  conversationRootStreamId?: string
  isHighlighted?: boolean
  surfaceClassName?: string
  rowInsetClassName?: string
  settlingRailClassName?: string
  suppressRowAccent?: boolean
  onNewSubtopic?: () => void
  onMoveToSubtopic?: () => void
}

export function MessageItem({
  workspaceId,
  streamId,
  message,
  authorName,
  currentUserId,
  continuation,
  streamLabel,
  conversationId,
  conversationRootStreamId,
  isHighlighted,
  surfaceClassName,
  rowInsetClassName,
  settlingRailClassName,
  suppressRowAccent,
  onNewSubtopic,
  onMoveToSubtopic,
}: MessageItemProps) {
  const { formatTime, formatFull } = useFormattedDate()
  const messageCollapse = useMessageCollapseSettings()
  const { openUserProfile, openBotProfile } = useUserProfile()
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editingSurfaceTouch, setEditingSurfaceTouch] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [reminderSheetOpen, setReminderSheetOpen] = useState(false)
  const [shareModalOpen, setShareModalOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const touchCapable = useTouchCapable()
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({
    onLongPress: openDrawer,
    enabled: touchCapable && !isEditing,
    deferToNativeLinks: true,
  })
  const interactiveName = (message.authorType === "user" || message.authorType === "bot") && Boolean(message.authorId)
  const theme = actorRowTheme(message.authorType)
  const rowAccentClass = suppressRowAccent ? "" : theme.rowAccent
  const attachments = message.attachments ?? []
  const linkPreviews = message.linkPreviews ?? []
  const rowStream = useStreamFromStore(workspaceId, streamId)

  const quoteReplyCtx = useQuoteReply()

  const conversationRead = useConversationRowRead()
  const rowRead = conversationRead
    ? conversationRead.state(streamId, message.id, message.sequence, message.createdAt)
    : "ungated"

  const isTouchInput = useInputMode() === "touch"
  const { deleteMessage, isDeleting } = useDeleteMessage(workspaceId)
  const startEditing = useCallback(() => {
    setEditingSurfaceTouch(isTouchInput)
    setIsEditing(true)
  }, [isTouchInput])
  const stopEditing = useCallback(() => {
    if (!editingSurfaceTouch) containerRef.current?.focus()
    setIsEditing(false)
    setEditingSurfaceTouch(false)
  }, [editingSurfaceTouch])
  const handleDelete = useCallback(async () => {
    await deleteMessage(message.id)
    setDeleteDialogOpen(false)
  }, [deleteMessage, message.id])

  const canAnchorConversation = Boolean(conversationId && conversationRootStreamId)

  const openAside = useOpenAside(workspaceId)
  const conversationRootStream = useStreamFromStore(workspaceId, conversationRootStreamId)
  const canOpenAside =
    canAnchorConversation &&
    isAsideHostType(conversationRootStream?.type ?? "") &&
    conversationRootStream?.e2eEnabled !== true &&
    !conversationRootStream?.archivedAt
  const handleOpenAside = useCallback(() => {
    if (!conversationId || !conversationRootStreamId) return
    void openAside({
      kind: "conversation",
      hostStreamId: conversationRootStreamId,
      conversationId,
      anchorId: streamId === conversationRootStreamId ? message.id : undefined,
    }).catch(() => {})
  }, [openAside, conversationId, conversationRootStreamId, streamId, message.id])

  const settleMessage = useSettleConversationMessage(workspaceId, conversationRootStreamId ?? streamId)
  const isSettling = Boolean(message.settling && conversationId)
  const handleKeepInConversation = useCallback(() => {
    if (!conversationId || settleMessage.isPending) return
    settleMessage.mutate(
      { messageId: message.id, conversationId },
      { onError: () => toast.error("Couldn't confirm the message. Please try again.") }
    )
  }, [settleMessage, conversationId, message.id])
  const onKeepInConversation = isSettling ? handleKeepInConversation : undefined
  const onNotThisTopic = isSettling ? onMoveToSubtopic : undefined

  const savedForMessage = useSavedForMessage(workspaceId, message.id)
  const saveMessageMutation = useSaveMessage(workspaceId)
  const unsaveMessageMutation = useDeleteSaved(workspaceId)
  const isSaved = !!savedForMessage && savedForMessage.status === "saved"
  const handleToggleSave = useCallback(() => {
    if (saveMessageMutation.isPending || unsaveMessageMutation.isPending) return
    if (!savedForMessage) {
      saveMessageMutation.mutate(
        { messageId: message.id, conversationId },
        { onError: () => toast.error("Could not save message") }
      )
      return
    }
    if (savedForMessage.status !== "saved") {
      saveMessageMutation.mutate(
        { messageId: message.id, conversationId },
        { onError: () => toast.error("Could not restore saved item") }
      )
      return
    }
    unsaveMessageMutation.mutate(savedForMessage.id, {
      onError: () => toast.error("Could not remove saved item"),
    })
  }, [savedForMessage, saveMessageMutation, unsaveMessageMutation, message.id, conversationId])
  const handleRequestReminder = useCallback(() => setReminderSheetOpen(true), [])

  const getMentionType = useMentionType()
  const getChannelUrl = useChannelUrl()
  const contentJson = useMemo(
    () =>
      parseMarkdown(message.contentMarkdown, getMentionType, undefined, {
        isKnownChannel: (slug) => getChannelUrl(slug) !== null,
      }),
    [message.contentMarkdown, getMentionType, getChannelUrl]
  )
  const inlineEditing = isEditing && !editingSurfaceTouch
  const editForm = (
    <MessageEditForm
      messageId={message.id}
      workspaceId={workspaceId}
      streamId={streamId}
      initialContentJson={contentJson}
      onSave={stopEditing}
      onCancel={stopEditing}
      onDelete={() => {
        stopEditing()
        setDeleteDialogOpen(true)
      }}
      authorName={authorName}
    />
  )

  const triggerQuote = useCallback(() => {
    const snippet = message.contentMarkdown.trim()
    if (!snippet || !quoteReplyCtx) return
    quoteReplyCtx.triggerQuoteReply({
      messageId: message.id,
      streamId,
      authorName,
      authorId: message.authorId,
      actorType: message.authorType,
      snippet,
      version: null,
      range: null,
    })
  }, [quoteReplyCtx, message.contentMarkdown, message.id, message.authorId, message.authorType, streamId, authorName])

  const { toggleByEmoji } = useMessageReactions(workspaceId, message.id)
  const handleAddReaction = useCallback(
    (emoji: string) => toggleByEmoji(emoji, message.reactions, currentUserId),
    [toggleByEmoji, message.reactions, currentUserId]
  )
  const activeReactionShortcodes = useMemo(() => {
    if (!currentUserId) return new Set<string>()
    const active = new Set<string>()
    for (const [shortcode, userIds] of Object.entries(message.reactions)) {
      if (userIds.includes(currentUserId)) active.add(stripShortcodeColons(shortcode))
    }
    return active
  }, [currentUserId, message.reactions])
  const allReactionShortcodes = useMemo(() => reactionShortcodes(message.reactions), [message.reactions])

  const { onCollapsibleChange: handleCollapsibleChange, isCollapsible: isLongMessage } = useCollapsibleProbe()

  const menuContext: MessageActionContext = {
    contentMarkdown: message.contentMarkdown,
    actorType: message.authorType,
    authorId: message.authorId,
    currentUserId: currentUserId ?? undefined,
    isThreadParent: true,
    getReplyUrl: () => "",
    messageId: message.id,
    workspaceId,
    streamId,
    conversationId,
    reactions: message.reactions,
    e2eEnabled: rowStream?.e2eEnabled === true,
    editedAt: message.editedAt ?? undefined,
    onShowHistory: () => setTimeout(() => setHistoryOpen(true), 0),
    onReact: handleAddReaction,
    onOpenFullPicker: () => setMobilePickerOpen(true),
    onEdit: startEditing,
    onDelete: () => setDeleteDialogOpen(true),
    onQuoteReply: quoteReplyCtx ? triggerQuote : undefined,
    onShare: rowStream?.e2eEnabled === true ? undefined : () => setShareModalOpen(true),
    isSaved,
    onToggleSave: handleToggleSave,
    onRequestReminder: handleRequestReminder,
    onOpenAside: canOpenAside ? handleOpenAside : undefined,
    viewInStream: {
      href: `/w/${workspaceId}/s/${streamId}?m=${message.id}`,
      label: viewInStreamLabel(rowStream?.type),
    },
    onLabelMessage: () => setLabelPickerOpen(true),
    onNewSubtopic,
    onMoveToSubtopic: isSettling ? undefined : onMoveToSubtopic,
    onKeepInConversation,
    onNotThisTopic,
    onMarkReadUpToHere:
      conversationRead && rowRead !== "read" ? () => conversationRead.markReadUpToHere(message.id) : undefined,
    onMarkUnread: conversationRead && rowRead !== "unread" ? () => conversationRead.markUnread(message.id) : undefined,
    isLongMessage,
    hasLinkPreviews: linkPreviews.length > 0,
    hasCodeBlocks: () => containsCodeBlock(contentJson),
  }

  const overflowMenu = (
    <div className={messageRowToolbarClassName(continuation)}>
      <div className="flex items-center gap-0.5 rounded-control border border-border/60 bg-popover/95 px-1 py-1 shadow-md backdrop-blur-sm">
        {onKeepInConversation && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
                aria-label="Keep here"
                onClick={onKeepInConversation}
              >
                <Check className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Keep here</TooltipContent>
          </Tooltip>
        )}
        {onNotThisTopic && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
                aria-label="Not this topic…"
                onClick={onNotThisTopic}
              >
                <FolderInput className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Not this topic…</TooltipContent>
          </Tooltip>
        )}
        <ReactionEmojiPicker
          workspaceId={workspaceId}
          onSelect={handleAddReaction}
          activeShortcodes={activeReactionShortcodes}
          allReactionShortcodes={allReactionShortcodes}
        />
        <SaveMessageButton workspaceId={workspaceId} messageId={message.id} conversationId={conversationId} />
        {quoteReplyCtx && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 shrink-0 text-muted-foreground hover:text-foreground"
                aria-label="Quote reply"
                onClick={triggerQuote}
              >
                <Quote className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Quote reply</TooltipContent>
          </Tooltip>
        )}
        <MessageContextMenu context={menuContext} saved={savedForMessage ?? null} />
      </div>
    </div>
  )

  const overlays = (
    <>
      {labelPickerOpen && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.MESSAGE}
          resourceId={message.id}
          open={labelPickerOpen}
          onOpenChange={setLabelPickerOpen}
        />
      )}
      {touchCapable && (
        <MessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          context={menuContext}
          authorName={authorName}
          sentAt={message.createdAt}
        />
      )}
      {mobilePickerOpen && (
        <ReactionEmojiPicker
          workspaceId={workspaceId}
          onSelect={handleAddReaction}
          activeShortcodes={activeReactionShortcodes}
          allReactionShortcodes={allReactionShortcodes}
          open={mobilePickerOpen}
          onOpenChange={setMobilePickerOpen}
        />
      )}
      {isEditing && editingSurfaceTouch && editForm}
      {deleteDialogOpen && (
        <DeleteMessageDialog
          open={deleteDialogOpen}
          onOpenChange={setDeleteDialogOpen}
          onConfirm={handleDelete}
          isDeleting={isDeleting}
        />
      )}
      {historyOpen && (
        <MessageHistoryDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          messageId={message.id}
          workspaceId={workspaceId}
          messageCreatedAt={String(message.createdAt)}
          currentContent={{
            contentMarkdown: message.contentMarkdown,
            editedAt: message.editedAt ?? undefined,
          }}
        />
      )}
      {reminderSheetOpen && (
        <ReminderPickerSheet
          open={reminderSheetOpen}
          onOpenChange={setReminderSheetOpen}
          workspaceId={workspaceId}
          messageId={message.id}
          conversationId={conversationId}
          saved={savedForMessage ?? null}
        />
      )}
      {shareModalOpen && (
        <ShareMessageModal
          open={shareModalOpen}
          onOpenChange={setShareModalOpen}
          workspaceId={workspaceId}
          previewMarkdown={message.contentMarkdown}
          attrs={{
            messageId: message.id,
            streamId,
            authorName,
            authorId: message.authorId,
            actorType: message.authorType,
            conversationId,
            version: null,
            range: null,
          }}
        />
      )}
    </>
  )

  const richBody = (
    <MarkdownBlockProvider messageId={message.id}>
      <CollapsibleBody
        kind="message"
        content={message.contentMarkdown}
        collapseAtHeight={messageCollapse.collapseAtHeight}
        collapseToHeight={messageCollapse.collapseToHeight}
        defaultCollapsed={messageCollapse.enabled}
        onCollapsibleChange={handleCollapsibleChange}
        trailing={
          <>
            <LinkPreviewList
              messageId={message.id}
              workspaceId={workspaceId}
              previews={linkPreviews}
              hydrateFromApi={false}
              renderBeforePreviews={(imageItems) =>
                (attachments.length > 0 || imageItems.length > 0) && (
                  <AttachmentList
                    attachments={attachments}
                    workspaceId={workspaceId}
                    additionalGalleryItems={imageItems}
                  />
                )
              }
            />
            <MemoPreviewList contentJson={contentJson} memoEmbeds={message.memoEmbeds} />
            <GiphyPreviewList contentJson={contentJson} />
          </>
        }
      >
        <MarkdownContent content={message.contentMarkdown} className="text-sm leading-relaxed" />
      </CollapsibleBody>
    </MarkdownBlockProvider>
  )
  const body = (
    <>
      <LinkPreviewProvider stream={rowStream}>
        {attachments.length > 0 ? (
          <AttachmentProvider
            workspaceId={workspaceId}
            attachments={attachments}
            contentMarkdown={message.contentMarkdown}
          >
            {richBody}
          </AttachmentProvider>
        ) : (
          richBody
        )}
      </LinkPreviewProvider>
      <MessageReactions
        reactions={message.reactions}
        workspaceId={workspaceId}
        messageId={message.id}
        currentUserId={currentUserId}
      />
    </>
  )

  const labelStack = (
    <LabelStack workspaceId={workspaceId} resourceType={LabelableResourceTypes.MESSAGE} resourceId={message.id} />
  )

  const swipe = useSwipeAction({
    onSwipe: triggerQuote,
    onSwipeDown: canOpenAside ? handleOpenAside : undefined,
    enabled: touchCapable && !!quoteReplyCtx && !isEditing,
  })
  const hasSwipe = swipe.isSwiping
  const swipeStyle = hasSwipe ? { transform: "translateX(var(--swipe-x))" } : undefined
  const swipePulled = swipe.isPulled
  const swipePullStyle = swipePulled ? { transform: "translateY(var(--swipe-y))" } : undefined

  const touchHandlers = touchCapable
    ? {
        onTouchStart: (e: React.TouchEvent) => {
          longPress.handlers.onTouchStart(e)
          swipe.handlers.onTouchStart(e)
        },
        onTouchMove: (e: React.TouchEvent) => {
          longPress.handlers.onTouchMove(e)
          swipe.handlers.onTouchMove(e)
        },
        onTouchEnd: () => {
          longPress.handlers.onTouchEnd()
          swipe.handlers.onTouchEnd()
        },
        onTouchCancel: () => {
          longPress.handlers.onTouchCancel()
          swipe.handlers.onTouchCancel()
        },
        onContextMenu: longPress.handlers.onContextMenu,
      }
    : undefined

  const settling = Boolean(message.settling) && !message.deletedAt
  const settlingRail = (
    <div
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-y-0 w-0 border-l-[2px] border-dashed transition-colors duration-300",
        settlingRailClassName ?? "left-0",
        settling ? "border-muted-foreground/40" : "border-transparent"
      )}
    />
  )
  const settlingHint = settling ? (
    <span className="sr-only">Still settling — this message may move to another topic</span>
  ) : null
  const contentClassName = cn(
    "message-content min-w-0 flex-1 transition-opacity duration-300",
    settling && "opacity-70"
  )

  const swipeReveal = hasSwipe ? (
    <SwipeReveal locked={swipe.isLocked} arm={swipe.arm} canPullDown={canOpenAside} />
  ) : null

  if (continuation) {
    const sentAt = new Date(message.createdAt)
    return (
      <div
        ref={containerRef}
        tabIndex={-1}
        data-message-row=""
        data-settling={settling ? "" : undefined}
        data-message-id={message.id}
        data-stream-id={streamId}
        data-author-name={authorName}
        data-author-id={message.authorId}
        data-actor-type={message.authorType}
        className={cn(
          "relative scroll-mt-12 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:overflow-visible",
          isTouchInput && !isEditing && "select-none",
          swipePulled && "z-10",
          rowInsetClassName
        )}
        data-swipe-follow
        style={swipePullStyle}
        {...touchHandlers}
      >
        {swipeReveal}
        <div
          className={cn(
            "group reveal-host relative flex gap-3 transition-[background-color,opacity]",
            "message-hover-wash",
            MESSAGE_ROW_CONTINUATION_PADDING,
            surfaceClassName,
            rowAccentClass,
            longPress.isPressed && "opacity-70",
            isHighlighted && "animate-highlight-flash"
          )}
          data-swipe-follow
          style={swipeStyle}
        >
          {settlingRail}
          <div
            className="w-8 shrink-0 pt-0.5 text-right font-mono text-[10px] tabular-nums leading-5 text-transparent transition-colors group-hover:text-muted-foreground/60"
            title={formatFull(sentAt)}
          >
            {formatTime(sentAt)}
          </div>
          <div className={contentClassName}>
            {settlingHint}
            {inlineEditing ? (
              editForm
            ) : (
              <>
                {body}
                {labelStack}
              </>
            )}
          </div>
          {!inlineEditing && overflowMenu}
          {overlays}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      data-message-row=""
      data-settling={settling ? "" : undefined}
      data-message-id={message.id}
      data-stream-id={streamId}
      data-author-name={authorName}
      data-author-id={message.authorId}
      data-actor-type={message.authorType}
      className={cn(
        "relative scroll-mt-12 overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:overflow-visible",
        isTouchInput && !isEditing && "select-none",
        swipePulled && "z-10",
        rowInsetClassName
      )}
      data-swipe-follow
      style={swipePullStyle}
      {...touchHandlers}
    >
      {swipeReveal}
      <div
        className={cn(
          "group reveal-host relative flex items-start gap-3 transition-[background-color,opacity]",
          "message-hover-wash",
          MESSAGE_ROW_HEAD_PADDING,
          surfaceClassName,
          rowAccentClass,
          longPress.isPressed && "opacity-70",
          isHighlighted && "animate-highlight-flash"
        )}
        data-swipe-follow
        style={swipeStyle}
      >
        {settlingRail}
        <ActorAvatar
          actorId={message.authorId}
          actorType={message.authorType}
          workspaceId={workspaceId}
          size="md"
          alt={authorName}
          showStatus={false}
        />
        <div className={contentClassName}>
          {settlingHint}
          <div className="mb-0.5 flex items-baseline gap-2">
            {interactiveName ? (
              <button
                type="button"
                onClick={() =>
                  message.authorType === "bot" ? openBotProfile(message.authorId) : openUserProfile(message.authorId)
                }
                className={cn("min-w-0 truncate text-left text-sm font-semibold hover:underline", theme.nameClassName)}
              >
                {authorName}
              </button>
            ) : (
              <span className={cn("min-w-0 truncate text-sm font-semibold", theme.nameClassName)}>{authorName}</span>
            )}
            {theme.badge}
            <Link
              to={`/w/${workspaceId}/s/${streamId}?m=${message.id}`}
              className="shrink-0 text-xs text-muted-foreground hover:underline"
            >
              <RelativeTime date={message.createdAt} />
            </Link>
            {message.editedAt && (
              <EditedIndicator editedAt={String(message.editedAt)} onShowHistory={() => setHistoryOpen(true)} />
            )}
            {labelStack}
            {streamLabel && (
              <MessageStreamByline
                workspaceId={workspaceId}
                streamId={streamId}
                name={streamLabel.name}
                type={streamLabel.type}
              />
            )}
          </div>
          {inlineEditing ? editForm : body}
        </div>
        {!inlineEditing && overflowMenu}
        {overlays}
      </div>
    </div>
  )
}

function MessageStreamByline({
  workspaceId,
  streamId,
  name,
  type,
}: {
  workspaceId: string
  streamId: string
  name: string
  type: StreamType
}) {
  const Icon = STREAM_ICONS[type]
  return (
    <Link
      to={`/w/${workspaceId}/s/${streamId}`}
      title={name}
      className="flex min-w-0 shrink items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <Icon className="h-3 w-3 shrink-0" aria-hidden />
      <span className="truncate">{name}</span>
    </Link>
  )
}
