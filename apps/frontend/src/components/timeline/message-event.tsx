import { memo, type ComponentProps, type ReactNode, useRef, useEffect, useState, useMemo, useCallback } from "react"
import {
  isAsideHostType,
  StreamTypes,
  isSentViaApi,
  LabelableResourceTypes,
  type StreamEvent,
  type AttachmentSummary,
  type ContentRange,
  type JSONContent,
  type LinkPreviewSummary,
  type MemoEmbedSummary,
  type ThreadSummary,
  type MovedFromProvenance,
} from "@threahq/types"
import { toast } from "sonner"
import { LazyTooltip } from "@/components/ui/lazy-overlay"
import { TooltipContent } from "@/components/ui/tooltip"
import { Button } from "@/components/ui/button"
import { MarkdownContent, AttachmentProvider } from "@/components/ui/markdown-content"
import { MessageContextBadge } from "@/components/composer"
import { RelativeTime } from "@/components/relative-time"
import { ActorAvatar, avatarKindFor } from "@/components/actor-avatar"
import { avatarShape } from "@/components/ui/avatar"
import { actorRowTheme } from "@/components/message/actor-row-theme"
import { ModelBadge } from "@/components/message/model-badge"
import {
  MESSAGE_ROW_CONTINUATION_PADDING,
  MESSAGE_ROW_HEAD_PADDING,
  messageRowToolbarClassName,
} from "@/components/message/message-row-layout"
import {
  usePendingMessages,
  usePendingMessageStatus,
  usePanel,
  usePanelId,
  useLatestPanel,
  useLatestRoute,
  createConversationPanelId,
  useLatestTrace,
} from "@/contexts"
import { useUserProfile } from "@/components/user-profile"
import { useDeleteMessage } from "@/hooks/use-delete-message"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { useRerenderAt } from "@/hooks/use-rerender-at"
import { formatStatusClearLabel } from "@/lib/status"
import { getStreamName } from "@/lib/streams"
import { useMessageMarkdownCopy } from "@/hooks/use-message-markdown-copy"
import { useDecryptedMessageContent, type DecryptedMessageContent } from "@/hooks/use-decrypted-message-content"
import { useEditLastMessage } from "./edit-last-message-context"
import {
  useActors,
  useMovedTombstone,
  useWorkspaceUserId,
  useMessageReactions,
  reactionShortcodes,
  focusAtEnd,
  findVisibleZoneEditor,
  useThreadDraft,
} from "@/hooks"
import { Quote, ReplyIcon, Check, ConversationIcon, CircleAlert } from "@/components/icons"
import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"
import { EmojiText, WorkspaceEmoji } from "@/components/workspace-emoji"
import { useIsMobileOrCoarse } from "@/hooks/use-pointer"
import { useInputMode } from "@/hooks/use-input-mode"
import { useConversationTitle } from "@/hooks/use-conversation-title"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useLongPress } from "@/hooks/use-long-press"
import { AttachmentGalleryHost, AttachmentList, useAttachmentGalleryHost } from "./attachment-list"
import { E2eAttachmentList } from "./e2e-attachment-list"
import type { AttachmentRef } from "@/lib/crypto/attachment-crypto"
import type { SealedSourceItem } from "@threahq/crypto"
import { MessageSourceList } from "./message-sources"
import { LinkPreviewList } from "./link-preview-list"
import { MemoPreviewList } from "./memo-preview-list"
import { GiphyPreviewList } from "./giphy-preview-list"
import { LinkPreviewProvider, useLinkPreviewContext } from "@/lib/markdown/link-preview-context"
import { CollapsibleBody, useCollapsibleProbe, useMessageCollapseSettings } from "@/lib/markdown/collapsible-body"
import { useJumboEmoji } from "@/lib/jumbo-emoji"
import { useRunFoldBody } from "./run-fold-context"
import { MarkdownBlockProvider } from "@/lib/markdown/markdown-block-context"
import { MessageContextMenu } from "./message-context-menu"
import { SaveMessageButton } from "./save-message-button"
import { ReminderPickerSheet } from "./reminder-picker-sheet"
import { useSavedForMessage, useSaveMessage, useDeleteSaved } from "@/hooks/use-saved"
import { useOpenAside } from "@/hooks/use-open-aside"
import { useAgentBlock } from "./agent-block-context"
import { parseMarkdown } from "@threahq/prosemirror"
import { MessageActionDrawer } from "./message-action-drawer"
import { containsCodeBlock, isAgentTraceActor } from "./message-actions"
import { ThreadSlot } from "./thread-slot"
import { useHostArchived } from "./host-archived-context"
import { useThreadAnchor } from "./use-thread-anchor"
import { DeleteMessageDialog } from "./delete-message-dialog"
import { MessageEditForm } from "./message-edit-form"
import { UnsentMessageEditForm } from "./unsent-message-edit-form"
import { UnsentMessageActionDrawer } from "./unsent-message-action-drawer"
import { EditedIndicator } from "./edited-indicator"
import { MovedFromIndicator } from "./moved-from-indicator"
import { MovedMessagesDrawer } from "./moved-messages-drawer"
import { SavedIndicator } from "@/components/saved/saved-indicator"
import { LabelStack } from "@/components/labels/label-stack"
import { LabelPicker } from "@/components/labels/label-picker"
import { MessageHistoryDialog } from "./message-history-dialog"
import { MessageReactions } from "./message-reactions"
import { ReactionEmojiPicker } from "./reaction-emoji-picker"
import { resolveQuoteSelection, resolveShareSelection, type QuoteSelection } from "@/lib/quote-selection"
import { registerReferenceSource } from "@/stores/reference-source-store"
import { useQuoteReply } from "./quote-reply-context"
import { useConversationReply } from "./conversation-reply-context"
import { useSwipeAction, type SwipeArm } from "@/hooks/use-swipe-action"
import { SwipeReveal } from "@/components/message/swipe-reveal"
import { useStreamFromStore } from "@/stores/stream-store"
import type { CachedStream } from "@/stores/workspace-store"
import { queueShareHandoff } from "@/stores/composer-handoff-store"
import { navigateAfterShareHandoff } from "@/lib/share-navigation"
import { ShareMessageModal } from "@/components/share/share-message-modal"
import { useIsOnline } from "@/components/layout/connection-status"
import type { BatchTimelineState } from "./event-list"
import { dispatchStartBatchSelect } from "@/lib/batch-selection-events"
import { dispatchMarkReadUpToHere, dispatchMarkUnread } from "@/lib/mark-read-events"
import { useRowReadState } from "./read-frontier-context"
import { ConversationPickerDrawer } from "./conversation-overlay/conversation-overlay"
import { useConversationOverlayRow } from "./conversation-overlay/row-context"
import { useMessageConversationId } from "./conversation-overlay/message-conversation-context"
import type { ConversationRevival } from "./conversation-overlay/model"
import { stripShortcodeColons } from "@/lib/emoji-picker"

const SLOW_SEND_THRESHOLD_MS = 5000
const NO_REACTIONS: Record<string, string[]> = {}
const NO_ATTACHMENTS: NonNullable<MessagePayload["attachments"]> = []

interface MessagePayload {
  messageId: string
  contentMarkdown: string
  contentJson?: JSONContent
  revision?: number
  attachments?: AttachmentSummary[]
  linkPreviews?: LinkPreviewSummary[]
  memoEmbeds?: MemoEmbedSummary[]
  replyCount?: number
  threadId?: string
  threadSummary?: ThreadSummary
  sessionId?: string
  editedAt?: string
  sentVia?: string
  reactions?: Record<string, string[]>
  movedFrom?: MovedFromProvenance
}

interface MessageEventProps {
  event: StreamEvent
  workspaceId: string
  streamId: string
  isThreadParent?: boolean
  isHighlighted?: boolean
  isNew?: boolean
  hideSessionCards?: boolean
  deferSecondaryHydration?: boolean
  groupContinuation?: boolean
  isFirstMessage?: boolean
  revival?: ConversationRevival
  modelBadgeId?: string
  batch?: BatchTimelineState
}

interface MessageLayoutProps {
  event: StreamEvent
  payload: MessagePayload
  workspaceId: string
  streamId: string
  actorName: string
  isFirstMessage?: boolean
  modelBadgeId?: string
  statusIndicator: ReactNode
  actions?: ReactNode
  hoverActions?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  attachmentRefs?: AttachmentRef[]
  sources?: SealedSourceItem[]
  containerClassName?: string
  isHighlighted?: boolean
  isNew?: boolean
  isEditing?: boolean
  isGroupContinuation?: boolean
  containerRef?: React.RefObject<HTMLDivElement | null>
  deferSecondaryHydration?: boolean
  touchHandlers?: {
    onTouchStart: (e: React.TouchEvent) => void
    onTouchEnd: () => void
    onTouchMove: (e: React.TouchEvent) => void
    onTouchCancel: () => void
    onContextMenu: (e: React.MouseEvent) => void
  }
  swipeActive?: boolean
  swipeLocked?: boolean
  swipeArm?: SwipeArm
  swipePulled?: boolean
  swipeCanPullDown?: boolean
  batch?: BatchTimelineState
  onCollapsibleChange?: (collapsible: boolean) => void
}

function focusVisibleZoneEditor(zone: HTMLElement | null, attempt = 0) {
  if (!zone) return

  const editor = findVisibleZoneEditor(zone)
  if (editor) {
    focusAtEnd(editor)
    return
  }

  if (attempt >= 4) return
  requestAnimationFrame(() => focusVisibleZoneEditor(zone, attempt + 1))
}

const MessageLinkPreviews = memo(function MessageLinkPreviews({
  messageId,
  workspaceId,
  previews,
  hydrateFromApi,
  renderBeforePreviews,
}: {
  messageId: string
  workspaceId: string
  previews?: LinkPreviewSummary[]
  hydrateFromApi?: boolean
  renderBeforePreviews?: React.ComponentProps<typeof LinkPreviewList>["renderBeforePreviews"]
}) {
  const linkPreviewContext = useLinkPreviewContext()
  return (
    <LinkPreviewList
      messageId={messageId}
      workspaceId={workspaceId}
      previews={previews}
      hoveredUrl={linkPreviewContext?.hoveredLinkUrl}
      hydrateFromApi={hydrateFromApi}
      renderBeforePreviews={renderBeforePreviews}
    />
  )
})

function ConversationProvenanceChip({ revival, workspaceId }: { revival: ConversationRevival; workspaceId: string }) {
  const { getPanelUrl } = usePanel()
  const href = getPanelUrl(createConversationPanelId(revival.conversationId))
  const topic = useConversationTitle(workspaceId, revival) || "an earlier conversation"
  return (
    <Link
      to={href}
      aria-label={`Continues ${topic} — open conversation`}
      className={cn(
        "group/prov mt-0.5 flex min-h-[26px] min-w-0 items-center gap-1.5 text-xs",
        "text-muted-foreground transition-colors hover:text-foreground"
      )}
    >
      <ConversationIcon className="h-3 w-3 shrink-0 text-muted-foreground/60 transition-colors group-hover/prov:text-foreground/70" />
      <span className="min-w-0 truncate">
        continues <span className="font-medium text-foreground/80 group-hover/prov:underline">{topic}</span>
      </span>
      {revival.previousActivityAt && (
        <RelativeTime date={revival.previousActivityAt} terse className="ml-1 shrink-0 text-muted-foreground/70" />
      )}
    </Link>
  )
}

function BatchSelectionAvatar({
  selected,
  actorId,
  actorType,
  workspaceId,
  alt,
}: {
  selected: boolean
  actorId: string | null | undefined
  actorType?: StreamEvent["actorType"]
  workspaceId: string
  alt: string
}) {
  return (
    <div
      data-batch-control
      data-state={selected ? "checked" : "unchecked"}
      className="message-avatar relative h-8 w-8 shrink-0 select-none"
    >
      <div aria-hidden={selected} className={cn("absolute inset-0", selected ? "hidden" : "block group-hover:hidden")}>
        <ActorAvatar
          actorId={actorId ?? null}
          actorType={actorType ?? null}
          workspaceId={workspaceId}
          size="md"
          alt={alt}
          showStatus={false}
        />
      </div>
      <div
        aria-hidden={!selected}
        className={cn(
          "absolute inset-0 place-content-center transition-colors duration-150",
          selected
            ? "grid bg-primary text-primary-foreground shadow-sm"
            : "hidden group-hover:grid border-2 border-primary bg-primary/5 text-primary"
        )}
        style={avatarShape(avatarKindFor(actorType ?? null))}
      >
        <Check className="h-4 w-4" strokeWidth={3} />
      </div>
    </div>
  )
}

function renderBatchLeading(
  batchEnabled: boolean,
  isContinuation: boolean,
  args: {
    selected: boolean
    actorId: string | null | undefined
    actorType?: StreamEvent["actorType"]
    workspaceId: string
    alt: string
    fallback: ReactNode
  }
): ReactNode {
  if (!batchEnabled) return args.fallback
  if (isContinuation) return <BatchSelectionDot selected={args.selected} />
  return (
    <BatchSelectionAvatar
      selected={args.selected}
      actorId={args.actorId}
      actorType={args.actorType}
      workspaceId={args.workspaceId}
      alt={args.alt}
    />
  )
}

function BatchSelectionDot({ selected }: { selected: boolean }) {
  return (
    <div
      data-batch-control
      data-state={selected ? "checked" : "unchecked"}
      className="message-avatar-spacer flex h-5 w-8 shrink-0 select-none items-center justify-end pr-1.5"
    >
      <span
        aria-hidden={!selected}
        className={cn(
          "grid h-3.5 w-3.5 place-content-center rounded-full border transition-all duration-150",
          selected
            ? "border-primary bg-primary text-primary-foreground"
            : "border-muted-foreground/30 bg-transparent group-hover:border-primary/60 group-hover:bg-primary/10"
        )}
      >
        {selected && <Check className="h-2.5 w-2.5" strokeWidth={3} />}
      </span>
    </div>
  )
}

const MessageAuthorStatus = memo(function MessageAuthorStatus({
  actorId,
  actorType,
  workspaceId,
}: {
  actorId: string | null
  actorType: StreamEvent["actorType"]
  workspaceId: string
}) {
  const { getActorAvatar } = useActors(workspaceId)
  const resolvedActorType = actorType ?? "user"
  const status = resolvedActorType === "user" && actorId ? getActorAvatar(actorId, resolvedActorType).status : undefined
  useRerenderAt(status?.expiresAt)
  if (!status?.emoji) return null
  const clears = formatStatusClearLabel(status.expiresAt)
  const glyph = (
    <span
      className="text-sm leading-none cursor-default"
      aria-label={status.text ? `Status: ${status.text}` : "Status"}
    >
      <WorkspaceEmoji workspaceId={workspaceId} emoji={status.emoji} />
    </span>
  )
  if (!status.text && !clears) return glyph
  return (
    <LazyTooltip trigger={glyph}>
      <TooltipContent>
        {status.text && <div>{status.text}</div>}
        {clears && <div className="text-muted-foreground">{clears}</div>}
      </TooltipContent>
    </LazyTooltip>
  )
})

const pickEncryption = (row: CachedStream) => ({ e2eEnabled: row.e2eEnabled === true })

function MessageLayout({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  statusIndicator,
  actions,
  hoverActions,
  footer,
  children,
  attachmentRefs,
  sources,
  containerClassName,
  isHighlighted,
  isNew,
  isEditing,
  isGroupContinuation,
  isFirstMessage,
  modelBadgeId,
  containerRef,
  deferSecondaryHydration,
  touchHandlers,
  swipeActive,
  swipeLocked,
  swipeArm,
  swipePulled,
  swipeCanPullDown,
  batch,
  onCollapsibleChange,
}: MessageLayoutProps) {
  const theme = actorRowTheme(event.actorType)
  const hasInteractiveName = (event.actorType === "user" || event.actorType === "bot") && event.actorId != null
  const { openUserProfile, openBotProfile } = useUserProfile()
  const { formatTime, formatFull } = useFormattedDate()

  const renderAsContinuation = isGroupContinuation && !isEditing

  const copyRef = useMessageMarkdownCopy(payload.contentMarkdown)
  const contentJson = useMemo(
    () => payload.contentJson ?? parseMarkdown(payload.contentMarkdown),
    [payload.contentJson, payload.contentMarkdown]
  )
  const encryption = useStreamFromStore(workspaceId, streamId, pickEncryption)
  const messageCollapse = useMessageCollapseSettings()
  const jumboEmoji = useJumboEmoji(payload.contentMarkdown)
  const runFold = useRunFoldBody(payload.messageId)
  const galleryHost = useAttachmentGalleryHost()
  const messageBody = children ?? (
    <LinkPreviewProvider stream={encryption}>
      <AttachmentProvider
        workspaceId={workspaceId}
        attachments={payload.attachments ?? NO_ATTACHMENTS}
        contentMarkdown={payload.contentMarkdown}
      >
        <MarkdownBlockProvider messageId={payload.messageId}>
          <CollapsibleBody
            kind="message"
            content={payload.contentMarkdown}
            collapseAtHeight={messageCollapse.collapseAtHeight}
            collapseToHeight={messageCollapse.collapseToHeight}
            defaultCollapsed={messageCollapse.enabled}
            group={runFold.group}
            onHeight={runFold.onHeight}
            onCollapsibleChange={onCollapsibleChange}
            trailing={
              <>
                <MessageLinkPreviews
                  messageId={payload.messageId}
                  workspaceId={workspaceId}
                  previews={payload.linkPreviews}
                  hydrateFromApi={!deferSecondaryHydration}
                  renderBeforePreviews={(imageItems) => (
                    <>
                      {attachmentRefs && attachmentRefs.length > 0 ? (
                        <E2eAttachmentList
                          workspaceId={workspaceId}
                          refs={attachmentRefs}
                          attachments={payload.attachments}
                        />
                      ) : (
                        ((payload.attachments?.length ?? 0) > 0 || imageItems.length > 0) && (
                          <AttachmentList
                            attachments={payload.attachments ?? NO_ATTACHMENTS}
                            workspaceId={workspaceId}
                            additionalGalleryItems={imageItems}
                            deferHydration={deferSecondaryHydration}
                            galleryHost={galleryHost}
                          />
                        )
                      )}
                      {sources && sources.length > 0 && <MessageSourceList sources={sources} />}
                      {isFirstMessage && <MessageContextBadge workspaceId={workspaceId} streamId={streamId} />}
                    </>
                  )}
                />
                <MemoPreviewList contentJson={contentJson} memoEmbeds={payload.memoEmbeds} />
                <GiphyPreviewList contentJson={contentJson} />
              </>
            }
          >
            <div ref={copyRef}>
              <MarkdownContent
                content={payload.contentMarkdown}
                className={jumboEmoji ? "text-[2rem] leading-tight" : "text-sm leading-relaxed"}
              />
            </div>
          </CollapsibleBody>
        </MarkdownBlockProvider>
      </AttachmentProvider>
    </LinkPreviewProvider>
  )

  const sentAt = new Date(event.createdAt)
  const gutterLabel = formatTime(sentAt)
  const gutterTitle = formatFull(sentAt)

  const leadingSlot: ReactNode = renderAsContinuation ? (
    <div
      className={cn(
        "message-avatar-spacer flex h-5 w-8 shrink-0 items-start justify-end pr-1",
        "font-mono text-[10px] tabular-nums leading-5 text-muted-foreground/0 group-hover:text-muted-foreground/60 transition-colors"
      )}
      aria-label={`sent at ${gutterLabel}`}
      title={gutterTitle}
    >
      {gutterLabel}
    </div>
  ) : (
    <ActorAvatar
      actorId={event.actorId}
      actorType={event.actorType}
      workspaceId={workspaceId}
      size="md"
      alt={actorName}
      className="message-avatar"
      showStatus={false}
    />
  )

  const headerRow: ReactNode = renderAsContinuation ? null : (
    <div className="flex items-baseline gap-2 mb-0.5">
      {hasInteractiveName ? (
        <button
          type="button"
          onClick={() => (event.actorType === "bot" ? openBotProfile(event.actorId!) : openUserProfile(event.actorId!))}
          className={cn("font-semibold text-sm hover:underline text-left", theme.nameClassName)}
        >
          <EmojiText>{actorName}</EmojiText>
        </button>
      ) : (
        <span className={cn("font-semibold text-sm", theme.nameClassName)}>
          <EmojiText>{actorName}</EmojiText>
        </span>
      )}
      {theme.badge}
      {event.actorType !== "bot" && payload.sentVia && isSentViaApi(payload.sentVia) && (
        <LazyTooltip
          trigger={<span className="text-[10px] text-muted-foreground/70 font-medium cursor-default">via API</span>}
        >
          <TooltipContent>Sent on behalf of this user by an API key</TooltipContent>
        </LazyTooltip>
      )}
      {statusIndicator}
      {modelBadgeId && <ModelBadge modelId={modelBadgeId} />}
      <MessageAuthorStatus actorId={event.actorId} actorType={event.actorType} workspaceId={workspaceId} />
      {actions}
    </div>
  )

  const rowAriaLabel = renderAsContinuation ? `Message from ${actorName}` : undefined
  const rowDataGroupContinuation = renderAsContinuation ? "true" : undefined
  const rowVerticalPadding = renderAsContinuation ? MESSAGE_ROW_CONTINUATION_PADDING : MESSAGE_ROW_HEAD_PADDING
  const isSelected = batch?.selectedMessageIds.has(payload.messageId) ?? false
  const isInvalidTarget = batch?.invalidTargetIds.has(payload.messageId) ?? false
  const isHoveredTarget = batch?.hoveredTargetId === payload.messageId
  const batchEnabled = batch?.enabled ?? false

  const handleBatchToggle = useCallback(
    (event: React.MouseEvent | React.KeyboardEvent) => {
      if (!batchEnabled) return
      event.preventDefault()
      event.stopPropagation()
      batch?.onToggleMessage(payload.messageId)
    },
    [batch, batchEnabled, payload.messageId]
  )

  const handleBatchKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!batchEnabled) return
      if (event.key === "Enter" || event.key === " ") {
        handleBatchToggle(event)
      }
    },
    [batchEnabled, handleBatchToggle]
  )

  return (
    <div
      ref={containerRef}
      data-author-name={actorName}
      data-message-id={payload.messageId}
      data-batch-invalid-target={isInvalidTarget ? "true" : undefined}
      data-author-id={event.actorId ?? ""}
      data-actor-type={event.actorType ?? "user"}
      data-group-continuation={rowDataGroupContinuation}
      className={cn("relative overflow-hidden sm:overflow-visible", swipePulled && "z-10", containerClassName)}
      data-swipe-follow
      style={swipePulled ? { transform: "translateY(var(--swipe-y))" } : undefined}
      aria-label={rowAriaLabel}
      role={batchEnabled ? "button" : undefined}
      tabIndex={batchEnabled ? 0 : undefined}
      aria-pressed={batchEnabled ? isSelected : undefined}
      onKeyDown={batchEnabled ? handleBatchKeyDown : undefined}
      {...touchHandlers}
      onClick={batchEnabled ? handleBatchToggle : undefined}
    >
      {swipeActive && (
        <SwipeReveal locked={!!swipeLocked} arm={swipeArm ?? "primary"} canPullDown={!!swipeCanPullDown} />
      )}
      <div
        className={cn(
          "message-item group reveal-host relative flex gap-3 px-timeline-gutter bg-background transition-[background-color]",
          rowVerticalPadding,
          theme.rowAccent,
          !batchEnabled && "message-hover-wash",
          isEditing &&
            !theme.rowAccent &&
            "before:content-[''] before:absolute before:-top-4 before:-bottom-4 before:left-0 before:right-0 before:bg-primary/[0.04] before:-z-10",
          isHighlighted && "animate-highlight-flash",
          isNew && !isHighlighted && "animate-new-message-fade",
          batchEnabled && "cursor-pointer select-none",
          batchEnabled && batch?.dragSelect && "touch-none",
          batchEnabled && isSelected && "bg-primary/[0.07] ring-1 ring-primary/45 ring-inset",
          batchEnabled && isInvalidTarget && "opacity-40 grayscale",
          batchEnabled && isHoveredTarget && "ring-2 ring-primary/60 ring-inset"
        )}
        data-swipe-follow
        style={swipeActive ? { transform: "translateX(var(--swipe-x))" } : undefined}
      >
        {renderBatchLeading(batchEnabled, !!renderAsContinuation, {
          selected: isSelected,
          actorId: event.actorId,
          actorType: event.actorType,
          workspaceId,
          alt: actorName,
          fallback: leadingSlot,
        })}
        <div
          inert={batchEnabled || undefined}
          className={cn("message-content flex-1 min-w-0", batchEnabled && "pointer-events-none")}
        >
          {headerRow}
          {messageBody}
          {footer}
        </div>
        {hoverActions && (
          <div
            className={cn(
              messageRowToolbarClassName(renderAsContinuation),
              isEditing && "!opacity-0 !pointer-events-none"
            )}
          >
            <div className="flex items-center gap-0.5 rounded-control border border-border/60 bg-popover/95 px-1 py-1 shadow-md backdrop-blur-sm">
              {hoverActions}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

interface MessageEventInnerProps {
  event: StreamEvent
  payload: MessagePayload
  workspaceId: string
  streamId: string
  actorName: string
  isThreadParent?: boolean
  isHighlighted?: boolean
  isNew?: boolean
  hideSessionCards?: boolean
  deferSecondaryHydration?: boolean
  groupContinuation?: boolean
  isFirstMessage?: boolean
  revival?: ConversationRevival
  modelBadgeId?: string
  attachmentRefs?: AttachmentRef[]
  sources?: SealedSourceItem[]
  e2eEnabled?: boolean
  e2eDecryptedMarkdown?: string
  batch?: BatchTimelineState
}

const QuoteReplyButton = memo(function QuoteReplyButton({ onQuoteReply }: { onQuoteReply: () => void }) {
  return (
    <LazyTooltip
      trigger={
        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 text-muted-foreground shrink-0 hover:text-foreground"
          aria-label="Quote reply"
          onClick={onQuoteReply}
        >
          <Quote className="h-3.5 w-3.5" />
        </Button>
      }
    >
      <TooltipContent>Quote reply</TooltipContent>
    </LazyTooltip>
  )
})

const ReplyInThreadLink = memo(function ReplyInThreadLink({
  panelId,
  ...props
}: { panelId: string } & Omit<ComponentProps<typeof Link>, "to">) {
  const { getPanelUrl } = usePanel()
  return <Link to={getPanelUrl(panelId)} {...props} />
})

const ReplyInThreadButton = memo(function ReplyInThreadButton({
  panelId,
  disabled,
}: {
  panelId: string
  disabled: boolean
}) {
  return (
    <LazyTooltip
      trigger={
        disabled ? (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground shrink-0"
            aria-label="Reply in thread"
            disabled
          >
            <ReplyIcon className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="h-6 w-6 text-muted-foreground shrink-0 hover:text-foreground"
          >
            <ReplyInThreadLink panelId={panelId} aria-label="Reply in thread">
              <ReplyIcon className="h-3.5 w-3.5" />
            </ReplyInThreadLink>
          </Button>
        )
      }
    >
      <TooltipContent>Reply in thread</TooltipContent>
    </LazyTooltip>
  )
})

function pickRowStreamFields(row: CachedStream) {
  return {
    type: row.type,
    parentStreamId: row.parentStreamId,
    rootStreamId: row.rootStreamId,
    archivedAt: row.archivedAt,
    originWorkspaceId: row.originWorkspaceId,
  }
}

function pickShareTarget(row: CachedStream) {
  return { id: row.id, type: row.type, displayName: row.displayName, slug: row.slug }
}

function buildShareToStreamLabel(target: { type: string; displayName: string | null; slug: string | null }): string {
  if (target.type === "channel") {
    const tag = getStreamName(target) ?? "channel"
    return `Share to ${tag}`
  }
  if (target.type === "dm") return "Share to DM"
  if (target.type === "scratchpad") return "Share to scratchpad"
  if (target.type === "thread") {
    const name = getStreamName(target) ?? "thread"
    return `Share to thread (${name})`
  }
  return "Share to parent"
}

function SentMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  isThreadParent: isThreadParentProp,
  isHighlighted,
  isNew,
  hideSessionCards,
  deferSecondaryHydration,
  groupContinuation,
  isFirstMessage,
  revival,
  modelBadgeId,
  attachmentRefs,
  sources,
  e2eEnabled,
  e2eDecryptedMarkdown,
  batch,
}: MessageEventInnerProps) {
  const panelId = usePanelId()
  const latestPanel = useLatestPanel()
  const latestRoute = useLatestRoute()
  const currentUserId = useWorkspaceUserId(workspaceId)
  const latestTrace = useLatestTrace()
  const quoteReplyCtx = useQuoteReply()
  const currentStream = useStreamFromStore(workspaceId, streamId, pickRowStreamFields)
  const sharedCopy = !!currentStream?.originWorkspaceId
  const parentStream = useStreamFromStore(workspaceId, currentStream?.parentStreamId ?? undefined, pickShareTarget)
  const rootStream = useStreamFromStore(workspaceId, currentStream?.rootStreamId ?? undefined, pickShareTarget)
  const rowRead = useRowReadState(event.sequence, payload.messageId)
  const showParentEntry = parentStream && rootStream && parentStream.id !== rootStream.id
  const replyCount = payload.replyCount ?? 0
  const threadId = payload.threadId
  const containerRef = useRef<HTMLDivElement>(null)

  const [isEditing, setIsEditing] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [mobilePickerOpen, setMobilePickerOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [shareRequest, setShareRequest] = useState<{
    version: number | null
    range: ContentRange | null
    previewMarkdown: string
  } | null>(null)
  const [moveDetailsOpen, setMoveDetailsOpen] = useState(false)
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const movedTombstoneEvent = useMovedTombstone(workspaceId, payload.movedFrom?.moveTombstoneId)

  const isMobile = useIsMobileOrCoarse()
  const touchCapable = useTouchCapable()
  const isTouchInput = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editingSurfaceTouch, setEditingSurfaceTouch] = useState(false)
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({
    onLongPress: openDrawer,
    enabled: touchCapable && !isEditing && !batch?.enabled,
    deferToNativeLinks: true,
  })

  const referenceSource = useMemo(
    () =>
      payload.contentJson
        ? {
            contentJson: payload.contentJson,
            revision: payload.revision ?? null,
            contentMarkdown: payload.contentMarkdown,
          }
        : null,
    [payload.contentJson, payload.revision, payload.contentMarkdown]
  )
  useEffect(() => {
    if (!referenceSource) return
    return registerReferenceSource(payload.messageId, referenceSource)
  }, [payload.messageId, referenceSource])

  const handleSwipeQuote = useCallback(() => {
    const snippet = payload.contentMarkdown.trim()
    if (!snippet) return
    quoteReplyCtx?.triggerQuoteReply({
      messageId: payload.messageId,
      streamId,
      authorName: actorName,
      authorId: event.actorId ?? "",
      actorType: event.actorType ?? "user",
      snippet,
      version: payload.revision ?? null,
      range: null,
    })
  }, [
    quoteReplyCtx,
    payload.messageId,
    payload.contentMarkdown,
    payload.revision,
    streamId,
    actorName,
    event.actorId,
    event.actorType,
  ])

  const startEditing = useCallback(() => {
    setEditingSurfaceTouch(isTouchInput)
    setIsEditing(true)
  }, [isTouchInput])

  const stopEditing = useCallback(() => {
    const zone = containerRef.current?.closest<HTMLElement>("[data-editor-zone]") ?? null
    const wasTouchSurface = editingSurfaceTouch
    setIsEditing(false)
    setEditingSurfaceTouch(false)
    if (wasTouchSurface) return
    requestAnimationFrame(() => focusVisibleZoneEditor(zone))
  }, [editingSurfaceTouch])

  const { registerMessage } = useEditLastMessage() ?? {}
  useEffect(() => {
    if (!registerMessage) return
    return registerMessage(payload.messageId, () => {
      containerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
      startEditing()
    })
  }, [payload.messageId, registerMessage, startEditing])

  const { effectiveThreadId, draftPanelId, replyPanelId } = useThreadAnchor(workspaceId, streamId, payload.messageId, {
    threadId,
  })
  const threadDraft = useThreadDraft(workspaceId, payload.messageId, effectiveThreadId)

  const hostArchived = useHostArchived()
  const threadSlot = !isThreadParentProp ? (
    <ThreadSlot
      anchorId={payload.messageId}
      streamId={streamId}
      hideSessionCards={hideSessionCards}
      replyCount={replyCount}
      threadId={effectiveThreadId}
      summary={payload.threadSummary}
      workspaceId={workspaceId}
      draft={threadDraft}
      draftPanelId={draftPanelId}
      hostArchived={hostArchived}
    />
  ) : null

  const { toggleByEmoji } = useMessageReactions(workspaceId, payload.messageId)
  const handleAddReaction = useCallback(
    (emoji: string) => toggleByEmoji(emoji, payload.reactions ?? {}, currentUserId),
    [toggleByEmoji, payload.reactions, currentUserId]
  )

  const activeReactionShortcodes = useMemo(() => {
    if (!currentUserId || !payload.reactions) return new Set<string>()
    const active = new Set<string>()
    for (const [shortcode, userIds] of Object.entries(payload.reactions)) {
      if (userIds.includes(currentUserId)) {
        active.add(stripShortcodeColons(shortcode))
      }
    }
    return active
  }, [currentUserId, payload.reactions])

  const allReactionShortcodes = useMemo(() => reactionShortcodes(payload.reactions), [payload.reactions])

  const { deleteMessage, isDeleting } = useDeleteMessage(workspaceId)
  const handleDelete = async () => {
    await deleteMessage(payload.messageId)
    setDeleteDialogOpen(false)
  }

  const savedForMessage = useSavedForMessage(workspaceId, payload.messageId)
  const { mutate: saveMessage, isPending: isSavePending } = useSaveMessage(workspaceId)
  const { mutate: unsaveMessage, isPending: isUnsavePending } = useDeleteSaved(workspaceId)
  const isSaved = !!savedForMessage && savedForMessage.status === "saved"
  const [reminderSheetOpen, setReminderSheetOpen] = useState(false)

  const handleToggleSave = useCallback(() => {
    if (isSavePending || isUnsavePending) return
    if (!savedForMessage) {
      saveMessage(
        { messageId: payload.messageId },
        {
          onError: () => toast.error("Could not save message"),
        }
      )
      return
    }
    if (savedForMessage.status !== "saved") {
      saveMessage(
        { messageId: payload.messageId },
        {
          onError: () => toast.error("Could not restore saved item"),
        }
      )
      return
    }
    unsaveMessage(savedForMessage.id, {
      onError: () => toast.error("Could not remove saved item"),
    })
  }, [savedForMessage, isSavePending, isUnsavePending, saveMessage, unsaveMessage, payload.messageId])

  const handleRequestReminder = useCallback(() => setReminderSheetOpen(true), [])

  const conversationOverlayRow = useConversationOverlayRow()
  const [conversationPickerOpen, setConversationPickerOpen] = useState(false)
  const handleRequestConversationPicker = useCallback(() => setConversationPickerOpen(true), [])

  const messageConversationId = useMessageConversationId(payload.messageId)
  const handleShowInConversation = useCallback(
    () => messageConversationId && latestPanel().openPanel(createConversationPanelId(messageConversationId)),
    [messageConversationId, latestPanel]
  )

  const conversationReplyCtx = useConversationReply()
  const handleReplyInConversation = useCallback(() => {
    if (messageConversationId) {
      conversationReplyCtx?.triggerReplyInConversation({ conversationId: messageConversationId })
    }
  }, [messageConversationId, conversationReplyCtx])

  const openAside = useOpenAside(workspaceId)
  const canOpenAside = isAsideHostType(currentStream?.type ?? "") && !e2eEnabled && !hostArchived
  const handleOpenAside = useCallback(() => {
    void openAside({ kind: "stream", hostStreamId: streamId, anchorId: payload.messageId }).catch(() => {})
  }, [openAside, streamId, payload.messageId])
  const swipe = useSwipeAction({
    onSwipe: handleSwipeQuote,
    onSwipeDown: canOpenAside ? handleOpenAside : undefined,
    enabled: touchCapable && !isEditing && !!quoteReplyCtx && !batch?.enabled,
  })

  const agentBlockCtx = useAgentBlock()
  const agentAuthor =
    (event.actorType === "persona" || event.actorType === "bot") && event.actorId ? event.actorId : null
  const canInsertAgentBlock =
    !!agentBlockCtx && !!agentAuthor && currentStream?.type === StreamTypes.ASIDE && !e2eEnabled
  const handleInsertAgentBlock = useCallback(() => {
    if (!agentBlockCtx || !agentAuthor) return
    const content = payload.contentJson?.content ?? parseMarkdown(payload.contentMarkdown).content ?? []
    agentBlockCtx.insertAgentBlock({ authorId: agentAuthor, authorName: actorName ?? agentAuthor, content })
  }, [agentBlockCtx, agentAuthor, actorName, payload.contentJson, payload.contentMarkdown])

  const awaitingServerId = payload.messageId === event.id

  const handleQuoteReply = useMemo(
    () =>
      quoteReplyCtx
        ? () =>
            quoteReplyCtx.triggerQuoteReply({
              messageId: payload.messageId,
              streamId,
              authorName: actorName,
              authorId: event.actorId ?? "",
              actorType: event.actorType ?? "user",
              snippet: payload.contentMarkdown,
              version: payload.revision ?? null,
              range: null,
            })
        : undefined,
    [
      quoteReplyCtx,
      payload.messageId,
      streamId,
      actorName,
      event.actorId,
      event.actorType,
      payload.contentMarkdown,
      payload.revision,
    ]
  )

  const { onCollapsibleChange: handleCollapsibleChange, isCollapsible: isLongMessage } = useCollapsibleProbe()

  const traceSessionId = isAgentTraceActor(event.actorType) ? payload.sessionId : undefined
  const actionContext = useMemo(
    () => ({
      contentMarkdown: payload.contentMarkdown,
      actorType: event.actorType,
      sessionId: payload.sessionId,
      isThreadParent: panelId === threadId || isThreadParentProp,
      awaitingServerId,
      sharedCopy,
      getReplyUrl: () => latestPanel().getPanelUrl(replyPanelId),
      getTraceUrl: traceSessionId ? () => latestTrace().getTraceUrl(traceSessionId, payload.messageId) : undefined,
      messageId: payload.messageId,
      workspaceId,
      streamId,
      authorId: event.actorId ?? undefined,
      currentUserId: currentUserId ?? undefined,
      editedAt: payload.editedAt,
      e2eEnabled,
      onEdit: startEditing,
      onDelete: () => setDeleteDialogOpen(true),
      onShowHistory: () => setTimeout(() => setHistoryOpen(true), 0),
      onReact: handleAddReaction,
      onOpenFullPicker: () => setMobilePickerOpen(true),
      reactions: payload.reactions,
      isSaved,
      onToggleSave: handleToggleSave,
      onLabelMessage: () => setLabelPickerOpen(true),
      onRequestReminder: handleRequestReminder,
      onOpenAside: canOpenAside ? handleOpenAside : undefined,
      onInsertAgentBlock: canInsertAgentBlock ? handleInsertAgentBlock : undefined,
      onQuoteReply: handleQuoteReply,
      onQuoteReplyWithSelection: quoteReplyCtx
        ? (selection: QuoteSelection) =>
            quoteReplyCtx.triggerQuoteReply({
              messageId: payload.messageId,
              streamId,
              authorName: actorName,
              authorId: event.actorId ?? "",
              actorType: event.actorType ?? "user",
              ...resolveQuoteSelection(
                {
                  contentJson: payload.contentJson,
                  revision: payload.revision,
                  contentMarkdown: payload.contentMarkdown,
                },
                selection
              ),
            })
        : undefined,
      onShareToRoot:
        rootStream && !sharedCopy
          ? () => {
              queueShareHandoff(workspaceId, rootStream.id, {
                messageId: payload.messageId,
                streamId,
                authorName: actorName,
                authorId: event.actorId ?? "",
                actorType: event.actorType ?? "user",
                version: payload.revision ?? null,
                range: null,
              })
              navigateAfterShareHandoff({
                workspaceId,
                targetStreamId: rootStream.id,
                ...latestRoute(),
                panel: latestPanel(),
              })
            }
          : undefined,
      shareToRootLabel: rootStream ? buildShareToStreamLabel(rootStream) : undefined,
      onShareToParent:
        showParentEntry && parentStream && !sharedCopy
          ? () => {
              queueShareHandoff(workspaceId, parentStream.id, {
                messageId: payload.messageId,
                streamId,
                authorName: actorName,
                authorId: event.actorId ?? "",
                actorType: event.actorType ?? "user",
                version: payload.revision ?? null,
                range: null,
              })
              navigateAfterShareHandoff({
                workspaceId,
                targetStreamId: parentStream.id,
                ...latestRoute(),
                panel: latestPanel(),
              })
            }
          : undefined,
      shareToParentLabel: showParentEntry && parentStream ? buildShareToStreamLabel(parentStream) : undefined,
      onShare: () =>
        setShareRequest({
          version: payload.revision ?? null,
          range: null,
          previewMarkdown: payload.contentMarkdown,
        }),
      onShareWithSelection: e2eEnabled
        ? undefined
        : (selection: QuoteSelection) => {
            const pin = resolveShareSelection(
              {
                contentJson: payload.contentJson,
                revision: payload.revision,
                contentMarkdown: payload.contentMarkdown,
              },
              selection
            )
            setShareRequest({
              version: pin.version,
              range: pin.range,
              previewMarkdown: pin.previewMarkdown ?? payload.contentMarkdown,
            })
          },
      onMoveToThread:
        !batch?.enabled && !isThreadParentProp && !currentStream?.archivedAt && !sharedCopy
          ? () => dispatchStartBatchSelect(streamId, "moveToThread", payload.messageId)
          : undefined,
      onSplitConversation:
        conversationOverlayRow && !batch?.enabled && !currentStream?.archivedAt && !sharedCopy
          ? () => dispatchStartBatchSelect(streamId, "splitConversation", payload.messageId)
          : undefined,
      onShowMoveDetails: movedTombstoneEvent ? () => setTimeout(() => setMoveDetailsOpen(true), 0) : undefined,
      onReassignConversation:
        conversationOverlayRow && !batch?.enabled && !sharedCopy ? handleRequestConversationPicker : undefined,
      onShowInConversation: messageConversationId ? handleShowInConversation : undefined,
      onReplyInConversation: messageConversationId && conversationReplyCtx ? handleReplyInConversation : undefined,
      onMarkReadUpToHere: rowRead !== "read" ? () => dispatchMarkReadUpToHere(streamId, event.id) : undefined,
      onMarkUnread: rowRead !== "unread" ? () => dispatchMarkUnread(streamId, payload.messageId) : undefined,
      isLongMessage,
      hasLinkPreviews: (payload.linkPreviews?.length ?? 0) > 0,
      hasCodeBlocks: () => containsCodeBlock(payload.contentJson),
    }),
    [
      isLongMessage,
      payload.linkPreviews,
      payload.contentMarkdown,
      payload.contentJson,
      payload.revision,
      payload.sessionId,
      payload.messageId,
      payload.editedAt,
      payload.reactions,
      payload.contentJson,
      payload.revision,
      e2eEnabled,
      event.id,
      event.actorType,
      event.actorId,
      rowRead,
      panelId,
      threadId,
      isThreadParentProp,
      awaitingServerId,
      sharedCopy,
      replyPanelId,
      latestPanel,
      traceSessionId,
      latestTrace,
      currentUserId,
      workspaceId,
      streamId,
      startEditing,
      handleAddReaction,
      handleQuoteReply,
      quoteReplyCtx,
      actorName,
      isSaved,
      handleToggleSave,
      handleRequestReminder,
      parentStream,
      rootStream,
      showParentEntry,
      latestRoute,
      isMobile,
      canOpenAside,
      handleOpenAside,
      canInsertAgentBlock,
      handleInsertAgentBlock,
      batch?.enabled,
      currentStream?.archivedAt,
      movedTombstoneEvent,
      conversationOverlayRow,
      handleRequestConversationPicker,
      messageConversationId,
      handleShowInConversation,
      conversationReplyCtx,
      handleReplyInConversation,
    ]
  )

  let footerContent: ReactNode
  if (isEditing && !editingSurfaceTouch) {
    footerContent = undefined
  } else {
    footerContent = (
      <>
        {revival && <ConversationProvenanceChip revival={revival} workspaceId={workspaceId} />}
        <MessageReactions
          reactions={payload.reactions ?? NO_REACTIONS}
          workspaceId={workspaceId}
          messageId={payload.messageId}
          currentUserId={currentUserId}
        />
        {groupContinuation && (
          <LabelStack
            workspaceId={workspaceId}
            resourceType={LabelableResourceTypes.MESSAGE}
            resourceId={payload.messageId}
          />
        )}
        {threadSlot}
      </>
    )
  }

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        modelBadgeId={modelBadgeId}
        attachmentRefs={attachmentRefs}
        sources={sources}
        onCollapsibleChange={handleCollapsibleChange}
        statusIndicator={
          <>
            <RelativeTime date={event.createdAt} className="text-xs text-muted-foreground" />
            {payload.editedAt && (
              <EditedIndicator editedAt={payload.editedAt} onShowHistory={() => setHistoryOpen(true)} />
            )}
            {payload.movedFrom && (
              <MovedFromIndicator
                workspaceId={workspaceId}
                movedFrom={payload.movedFrom}
                onClick={movedTombstoneEvent ? () => setMoveDetailsOpen(true) : undefined}
              />
            )}
            <SavedIndicator saved={savedForMessage ?? null} />
            <LabelStack
              workspaceId={workspaceId}
              resourceType={LabelableResourceTypes.MESSAGE}
              resourceId={payload.messageId}
            />
          </>
        }
        isEditing={isEditing && !editingSurfaceTouch}
        isGroupContinuation={groupContinuation}
        hoverActions={
          batch?.enabled ? undefined : (
            <>
              <ReactionEmojiPicker
                workspaceId={workspaceId}
                onSelect={handleAddReaction}
                activeShortcodes={activeReactionShortcodes}
                allReactionShortcodes={allReactionShortcodes}
              />
              <SaveMessageButton workspaceId={workspaceId} messageId={payload.messageId} />
              {handleQuoteReply && <QuoteReplyButton onQuoteReply={handleQuoteReply} />}
              {!sharedCopy && <ReplyInThreadButton panelId={replyPanelId} disabled={awaitingServerId} />}
              <MessageContextMenu context={actionContext} saved={savedForMessage ?? null} />
            </>
          )
        }
        footer={footerContent}
        containerRef={containerRef}
        isHighlighted={isHighlighted}
        isNew={isNew}
        deferSecondaryHydration={deferSecondaryHydration}
        containerClassName={cn(
          "scroll-mt-12",
          isTouchInput && !isEditing && "select-none",
          longPress.isPressed && "opacity-70 transition-opacity duration-100"
        )}
        swipeActive={touchCapable && swipe.isSwiping}
        swipeLocked={touchCapable ? swipe.isLocked : undefined}
        swipeArm={touchCapable ? swipe.arm : undefined}
        swipePulled={touchCapable && swipe.isPulled}
        swipeCanPullDown={touchCapable && canOpenAside}
        touchHandlers={
          touchCapable && !batch?.enabled
            ? {
                onTouchStart: (e: React.TouchEvent) => {
                  longPress.handlers.onTouchStart(e)
                  swipe.handlers.onTouchStart(e)
                },
                onTouchEnd: () => {
                  longPress.handlers.onTouchEnd()
                  swipe.handlers.onTouchEnd()
                },
                onTouchMove: (e: React.TouchEvent) => {
                  longPress.handlers.onTouchMove(e)
                  swipe.handlers.onTouchMove(e)
                },
                onTouchCancel: () => {
                  longPress.handlers.onTouchCancel()
                  swipe.handlers.onTouchCancel()
                },
                onContextMenu: longPress.handlers.onContextMenu,
              }
            : undefined
        }
        batch={batch}
      >
        {isEditing && !editingSurfaceTouch ? (
          <MessageEditForm
            messageId={payload.messageId}
            workspaceId={workspaceId}
            streamId={streamId}
            initialContentJson={payload.contentJson}
            onSave={stopEditing}
            onCancel={stopEditing}
            onDelete={() => {
              stopEditing()
              setDeleteDialogOpen(true)
            }}
          />
        ) : undefined}
      </MessageLayout>
      {isEditing && editingSurfaceTouch && (
        <MessageEditForm
          messageId={payload.messageId}
          workspaceId={workspaceId}
          streamId={streamId}
          initialContentJson={payload.contentJson}
          onSave={stopEditing}
          onCancel={stopEditing}
          onDelete={() => {
            stopEditing()
            setDeleteDialogOpen(true)
          }}
          authorName={actorName}
        />
      )}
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
          messageId={payload.messageId}
          workspaceId={workspaceId}
          messageCreatedAt={event.createdAt}
          currentContent={{
            contentMarkdown: payload.contentMarkdown,
            editedAt: payload.editedAt,
          }}
        />
      )}
      {shareRequest && (
        <ShareMessageModal
          open
          onOpenChange={(next) => {
            if (!next) setShareRequest(null)
          }}
          workspaceId={workspaceId}
          attrs={{
            messageId: payload.messageId,
            streamId,
            authorName: actorName,
            authorId: event.actorId ?? "",
            actorType: event.actorType ?? "user",
            version: shareRequest.version,
            range: shareRequest.range,
          }}
          previewMarkdown={shareRequest.previewMarkdown}
          sourcePlaintext={e2eDecryptedMarkdown}
        />
      )}
      {moveDetailsOpen && movedTombstoneEvent && (
        <MovedMessagesDrawer
          open={moveDetailsOpen}
          onOpenChange={setMoveDetailsOpen}
          event={movedTombstoneEvent}
          workspaceId={workspaceId}
        />
      )}
      {labelPickerOpen && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.MESSAGE}
          resourceId={payload.messageId}
          open={labelPickerOpen}
          onOpenChange={setLabelPickerOpen}
        />
      )}
      {touchCapable && (
        <MessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          context={actionContext}
          authorName={actorName}
          sentAt={event.createdAt}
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
      {reminderSheetOpen && (
        <ReminderPickerSheet
          open={reminderSheetOpen}
          onOpenChange={setReminderSheetOpen}
          workspaceId={workspaceId}
          messageId={payload.messageId}
          saved={savedForMessage ?? null}
        />
      )}
      {conversationPickerOpen && conversationOverlayRow && (
        <ConversationPickerDrawer
          open={conversationPickerOpen}
          onOpenChange={setConversationPickerOpen}
          overlay={conversationOverlayRow.overlay}
          annotation={conversationOverlayRow.annotation}
          messageId={payload.messageId}
          messageCreatedAt={event.createdAt}
          workspaceId={workspaceId}
        />
      )}
    </>
  )
}

function PendingMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  deferSecondaryHydration,
  groupContinuation,
  isFirstMessage,
}: MessageEventInnerProps) {
  const { markEditing, deleteMessage } = usePendingMessages()
  const isOnline = useIsOnline()
  const touchCapable = useTouchCapable()
  const isTouchInput = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({ onLongPress: openDrawer, enabled: touchCapable, deferToNativeLinks: true })

  const [slowEnough, setSlowEnough] = useState(
    () => Date.now() - new Date(event.createdAt).getTime() >= SLOW_SEND_THRESHOLD_MS
  )
  useEffect(() => {
    if (slowEnough) return
    const remaining = SLOW_SEND_THRESHOLD_MS - (Date.now() - new Date(event.createdAt).getTime())
    if (remaining <= 0) {
      setSlowEnough(true)
      return
    }
    const id = window.setTimeout(() => setSlowEnough(true), remaining)
    return () => window.clearTimeout(id)
  }, [slowEnough, event.createdAt])

  const showPendingState = !isOnline || slowEnough

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        deferSecondaryHydration={deferSecondaryHydration}
        isGroupContinuation={groupContinuation}
        containerClassName={cn(
          showPendingState && "opacity-60",
          isTouchInput && "select-none",
          longPress.isPressed && "opacity-40 transition-opacity duration-100"
        )}
        touchHandlers={touchCapable ? longPress.handlers : undefined}
        statusIndicator={
          showPendingState ? (
            <span className="text-xs text-muted-foreground opacity-0 animate-fade-in-delayed">
              {isOnline ? "Sending..." : "Waiting to send"}
            </span>
          ) : null
        }
        hoverActions={
          <>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void markEditing(event.id)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground"
              onClick={() => void deleteMessage(workspaceId, event.id)}
            >
              Delete
            </Button>
          </>
        }
        footer={null}
      />
      {touchCapable && (
        <UnsentMessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          contentMarkdown={payload.contentMarkdown}
          authorName={actorName}
          onEdit={() => void markEditing(event.id)}
          onDelete={() => void deleteMessage(workspaceId, event.id)}
        />
      )}
    </>
  )
}

function FailedMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  deferSecondaryHydration,
  isFirstMessage,
}: MessageEventInnerProps) {
  const { retryMessage, markEditing, deleteMessage } = usePendingMessages()
  const touchCapable = useTouchCapable()
  const isTouchInput = useInputMode() === "touch"
  const [drawerOpen, setDrawerOpen] = useState(false)
  const openDrawer = useCallback(() => setDrawerOpen(true), [])
  const longPress = useLongPress({ onLongPress: openDrawer, enabled: touchCapable, deferToNativeLinks: true })

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        deferSecondaryHydration={deferSecondaryHydration}
        containerClassName={cn(
          isTouchInput && "select-none",
          longPress.isPressed && "opacity-70 transition-opacity duration-100"
        )}
        touchHandlers={touchCapable ? longPress.handlers : undefined}
        statusIndicator={
          <span className="inline-flex items-center gap-1 text-xs text-destructive">
            <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />
            Failed to send
          </span>
        }
        actions={
          <div className="flex gap-1 mt-1 hidden sm:flex">
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void retryMessage(event.id)}>
              Retry
            </Button>
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => void markEditing(event.id)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs text-muted-foreground"
              onClick={() => void deleteMessage(workspaceId, event.id)}
            >
              Delete
            </Button>
          </div>
        }
        footer={null}
      />
      {touchCapable && (
        <UnsentMessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          contentMarkdown={payload.contentMarkdown}
          authorName={actorName}
          onRetry={() => void retryMessage(event.id)}
          onEdit={() => void markEditing(event.id)}
          onDelete={() => void deleteMessage(workspaceId, event.id)}
        />
      )}
    </>
  )
}

function EditingMessageEvent({
  event,
  payload,
  workspaceId,
  streamId,
  actorName,
  deferSecondaryHydration,
  isFirstMessage,
}: MessageEventInnerProps) {
  const isTouchInput = useInputMode() === "touch"
  const [editingSurfaceTouch] = useState(isTouchInput)
  const containerRef = useRef<HTMLDivElement>(null)

  const stopEditing = useCallback(() => {
    const zone = containerRef.current?.closest<HTMLElement>("[data-editor-zone]") ?? null
    if (editingSurfaceTouch) return
    requestAnimationFrame(() => focusVisibleZoneEditor(zone))
  }, [editingSurfaceTouch])

  return (
    <>
      <MessageLayout
        event={event}
        payload={payload}
        workspaceId={workspaceId}
        streamId={streamId}
        actorName={actorName}
        isFirstMessage={isFirstMessage}
        deferSecondaryHydration={deferSecondaryHydration}
        isEditing={!editingSurfaceTouch}
        containerRef={containerRef}
        statusIndicator={<span className="text-xs text-muted-foreground">Editing unsent message</span>}
      >
        {!editingSurfaceTouch ? (
          <UnsentMessageEditForm
            messageId={event.id}
            workspaceId={workspaceId}
            streamId={streamId}
            initialContentJson={payload.contentJson}
            onDone={stopEditing}
          />
        ) : undefined}
      </MessageLayout>
      {editingSurfaceTouch && (
        <UnsentMessageEditForm
          messageId={event.id}
          workspaceId={workspaceId}
          streamId={streamId}
          initialContentJson={payload.contentJson}
          onDone={stopEditing}
          authorName={actorName}
        />
      )}
    </>
  )
}

function makePlaceholderJson(text: string): JSONContent {
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] }
}

function applyDecryptedContent(payload: MessagePayload, decrypted: DecryptedMessageContent): MessagePayload {
  switch (decrypted.status) {
    case "plaintext":
      return payload
    case "decrypted":
      return { ...payload, contentMarkdown: decrypted.contentMarkdown, contentJson: decrypted.contentJson }
    case "locked": {
      const text = "🔒 Locked — unlock to view"
      return { ...payload, contentMarkdown: text, contentJson: makePlaceholderJson(text) }
    }
    case "pending":
      return payload
    case "failed": {
      const text = "🔒 Decryption failed"
      return { ...payload, contentMarkdown: text, contentJson: makePlaceholderJson(text) }
    }
  }
}

function DecryptingPlaceholder({ groupContinuation }: { groupContinuation: boolean }) {
  return (
    <div className="flex gap-3 px-timeline-gutter py-1" aria-hidden="true">
      {groupContinuation ? (
        <div className="w-8 shrink-0" />
      ) : (
        <div className="h-8 w-8 shrink-0 rounded-full bg-muted/40" />
      )}
      <div className="flex-1 self-center">
        <div className="h-3 max-w-[14rem] rounded-inline bg-muted/30" />
      </div>
    </div>
  )
}

export function MessageEvent({
  event,
  workspaceId,
  streamId,
  isThreadParent,
  isHighlighted,
  isNew,
  hideSessionCards = false,
  deferSecondaryHydration = false,
  groupContinuation = false,
  isFirstMessage = false,
  revival,
  modelBadgeId,
  batch,
}: MessageEventProps) {
  const rawPayload = event.payload as MessagePayload
  const currentUserId = useWorkspaceUserId(workspaceId)
  const decrypted = useDecryptedMessageContent(event, workspaceId, currentUserId)
  const payload = useMemo(() => applyDecryptedContent(rawPayload, decrypted), [rawPayload, decrypted])
  const status = usePendingMessageStatus(event.id)
  const { getActorName } = useActors(workspaceId)

  const actorName = getActorName(event.actorId, event.actorType)

  if (decrypted.status === "pending") return <DecryptingPlaceholder groupContinuation={groupContinuation} />

  let row: ReactNode
  switch (status) {
    case "pending":
      row = (
        <PendingMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          isThreadParent={isThreadParent}
          deferSecondaryHydration={deferSecondaryHydration}
          groupContinuation={groupContinuation}
          isFirstMessage={isFirstMessage}
        />
      )
      break
    case "failed":
      row = (
        <FailedMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          isThreadParent={isThreadParent}
          deferSecondaryHydration={deferSecondaryHydration}
          isFirstMessage={isFirstMessage}
        />
      )
      break
    case "editing":
      row = (
        <EditingMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          deferSecondaryHydration={deferSecondaryHydration}
          isFirstMessage={isFirstMessage}
        />
      )
      break
    default:
      row = (
        <SentMessageEvent
          event={event}
          payload={payload}
          workspaceId={workspaceId}
          streamId={streamId}
          actorName={actorName}
          isThreadParent={isThreadParent}
          isHighlighted={isHighlighted}
          isNew={isNew}
          hideSessionCards={hideSessionCards}
          deferSecondaryHydration={deferSecondaryHydration}
          groupContinuation={groupContinuation}
          isFirstMessage={isFirstMessage}
          revival={revival}
          modelBadgeId={modelBadgeId}
          attachmentRefs={decrypted.status === "decrypted" ? decrypted.attachmentRefs : undefined}
          sources={decrypted.status === "decrypted" ? decrypted.sources : undefined}
          e2eEnabled={decrypted.status !== "plaintext"}
          e2eDecryptedMarkdown={decrypted.status === "decrypted" ? decrypted.contentMarkdown : undefined}
          batch={batch}
        />
      )
  }
  return <AttachmentGalleryHost>{row}</AttachmentGalleryHost>
}
