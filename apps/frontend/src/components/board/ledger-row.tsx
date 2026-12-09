import { useCallback, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react"
import { Link, useNavigate } from "react-router-dom"
import { toast } from "sonner"
import { ChevronUp, ChevronDown, ChevronRight, CornerDownRight, Paperclip, Link2, Pencil } from "lucide-react"
import { LabelableResourceTypes, LinkPreviewContentTypes } from "@threahq/types"
import { MessageItem, type RenderableMessage } from "@/components/message/message-item"
import { ActorAvatar } from "@/components/actor-avatar"
import { actorRowTheme } from "@/components/message/actor-row-theme"
import { MessageContextMenu } from "@/components/timeline/message-context-menu"
import { MessageActionDrawer } from "@/components/timeline/message-action-drawer"
import { MessageHistoryDialog } from "@/components/timeline/message-history-dialog"
import { isGalleryPreviewableAttachment } from "@/components/timeline/attachment-list"
import { ReactionEmojiPicker } from "@/components/timeline/reaction-emoji-picker"
import { ReminderPickerSheet } from "@/components/timeline/reminder-picker-sheet"
import type { MessageActionContext } from "@/components/timeline/message-actions"
import { LabelPicker } from "@/components/labels/label-picker"
import { useMediaGallery } from "@/contexts"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { useLongPress } from "@/hooks/use-long-press"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useTouchCapable } from "@/hooks/use-touch-capable"
import { useIsMobile } from "@/hooks/use-mobile"
import { useMessageReactions, reactionShortcodes } from "@/hooks/use-message-reactions"
import { stripShortcodeColons } from "@/lib/emoji-picker"
import { useSavedForMessage, useSaveMessage, useDeleteSaved } from "@/hooks/use-saved"
import { useSettleConversationMessage } from "@/hooks/use-conversations"
import { useBoardScopeDraftIndex, useBoardSubtopicDraftIndex } from "@/hooks"
import { boardBranchReplyDraftKey } from "@/lib/board/draft-keys"
import { leadLine, rowArtifacts } from "@/lib/board/ledger"
import { resolveInternalAppPath } from "@/lib/internal-url"
import { classifyDraftLink } from "@/lib/in-app-links"
import { MemoPreviewDialog } from "@/components/memo/memo-preview-dialog"
import { cn } from "@/lib/utils"
import { EmojiText } from "@/components/workspace-emoji"

const TOMBSTONE_LEAD = "This message was deleted"
const EMPTY_LEAD = "(no text)"
const SYNTHETIC_CLICK_SUPPRESS_MS = 700

interface LedgerRowProps {
  workspaceId: string
  streamId: string
  message: RenderableMessage
  authorName: string
  currentUserId: string | null
  expanded: boolean
  onToggle: () => void
  unread?: boolean
  leadLineLength: number
  conversationId: string
  conversationRootStreamId: string
  onNewSubtopic?: () => void
  onMoveToSubtopic?: () => void
  indent?: "branch"
}

export function LedgerRow({
  workspaceId,
  streamId,
  message,
  authorName,
  currentUserId,
  expanded,
  onToggle,
  unread,
  leadLineLength,
  conversationId,
  conversationRootStreamId,
  onNewSubtopic,
  onMoveToSubtopic,
  indent,
}: LedgerRowProps) {
  const { formatTime, formatFull } = useFormattedDate()
  const { openMedia } = useMediaGallery()
  const touchCapable = useTouchCapable()
  const narrow = useIsMobile()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [reminderSheetOpen, setReminderSheetOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)

  const theme = actorRowTheme(message.authorType)
  const tombstone = Boolean(message.deletedAt)
  const sentAt = useMemo(() => new Date(message.createdAt), [message.createdAt])
  const artifacts = rowArtifacts(message)
  const linkPreview = artifacts.firstLinkLabel
    ? (message.linkPreviews ?? []).find((p) => p.contentType !== LinkPreviewContentTypes.STREAM_LINK)
    : undefined
  const firstAttachment = message.attachments?.[0] ?? null
  const settling = Boolean(message.settling) && !tombstone

  const { toEmoji } = useWorkspaceEmoji(workspaceId)
  const lead = tombstone ? TOMBSTONE_LEAD : ledgerLead(message.contentMarkdown, leadLineLength, artifacts, toEmoji)

  const suppressClicksUntilRef = useRef(0)
  const clickSuppressed = useCallback(() => Date.now() < suppressClicksUntilRef.current, [])
  const openDrawer = useCallback(() => {
    suppressClicksUntilRef.current = Date.now() + SYNTHETIC_CLICK_SUPPRESS_MS
    setDrawerOpen(true)
  }, [])
  const longPress = useLongPress({
    onLongPress: openDrawer,
    enabled: touchCapable && !tombstone,
    deferToNativeLinks: true,
  })
  const handleToggle = useCallback(() => {
    if (clickSuppressed()) return
    onToggle()
  }, [clickSuppressed, onToggle])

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

  const savedForMessage = useSavedForMessage(workspaceId, message.id)
  const saveMessageMutation = useSaveMessage(workspaceId)
  const unsaveMessageMutation = useDeleteSaved(workspaceId)
  const isSaved = !!savedForMessage && savedForMessage.status === "saved"
  const handleToggleSave = useCallback(() => {
    if (saveMessageMutation.isPending || unsaveMessageMutation.isPending) return
    if (!savedForMessage || savedForMessage.status !== "saved") {
      saveMessageMutation.mutate(
        { messageId: message.id, conversationId },
        { onError: () => toast.error("Could not save message") }
      )
      return
    }
    unsaveMessageMutation.mutate(savedForMessage.id, { onError: () => toast.error("Could not remove saved item") })
  }, [savedForMessage, saveMessageMutation, unsaveMessageMutation, message.id, conversationId])

  const settleMessage = useSettleConversationMessage(workspaceId, conversationRootStreamId)
  const isSettling = Boolean(message.settling && conversationId)
  const handleKeepInConversation = useCallback(() => {
    if (settleMessage.isPending) return
    settleMessage.mutate(
      { messageId: message.id, conversationId },
      { onError: () => toast.error("Couldn't confirm the message. Please try again.") }
    )
  }, [settleMessage, conversationId, message.id])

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
    editedAt: message.editedAt ?? undefined,
    onShowHistory: () => setTimeout(() => setHistoryOpen(true), 0),
    onReact: handleAddReaction,
    onOpenFullPicker: () => setPickerOpen(true),
    isSaved,
    onToggleSave: handleToggleSave,
    onRequestReminder: () => setReminderSheetOpen(true),
    onLabelMessage: () => setLabelPickerOpen(true),
    onNewSubtopic,
    onMoveToSubtopic: isSettling ? undefined : onMoveToSubtopic,
    onKeepInConversation: isSettling ? handleKeepInConversation : undefined,
    onNotThisTopic: isSettling ? onMoveToSubtopic : undefined,
  }

  const overlays = tombstone ? null : (
    <>
      {touchCapable && (
        <MessageActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          context={menuContext}
          authorName={authorName}
          sentAt={message.createdAt}
        />
      )}
      {labelPickerOpen && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.MESSAGE}
          resourceId={message.id}
          open={labelPickerOpen}
          onOpenChange={setLabelPickerOpen}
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
      {pickerOpen && (
        <ReactionEmojiPicker
          workspaceId={workspaceId}
          onSelect={handleAddReaction}
          activeShortcodes={activeReactionShortcodes}
          allReactionShortcodes={allReactionShortcodes}
          open={pickerOpen}
          onOpenChange={setPickerOpen}
        />
      )}
    </>
  )

  const railClassName = cn(
    "border-l-2 pl-2",
    unread ? "border-destructive/70" : "border-muted-foreground/20",
    indent === "branch" && "ml-3"
  )

  const glyph = (
    <ActorAvatar
      actorId={message.authorId}
      actorType={message.authorType}
      workspaceId={workspaceId}
      size="xs"
      className="h-4 w-4 rounded-full"
      showStatus={false}
    />
  )

  const time = (
    <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/70" title={formatFull(sentAt)}>
      {formatTime(sentAt)}
    </span>
  )

  if (expanded) {
    const actorRail = theme.railClassName
    return (
      <div className={railClassName}>
        <button
          type="button"
          onClick={onToggle}
          aria-label="Collapse message"
          aria-expanded
          className="flex w-full items-center gap-2 rounded py-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {glyph}
          {time}
          <ChevronUp aria-hidden className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
        </button>
        <MessageItem
          workspaceId={workspaceId}
          streamId={streamId}
          message={message}
          authorName={authorName}
          currentUserId={currentUserId}
          conversationId={conversationId}
          conversationRootStreamId={conversationRootStreamId}
          onNewSubtopic={onNewSubtopic}
          onMoveToSubtopic={onMoveToSubtopic}
          suppressRowAccent
          surfaceClassName={actorRail ? cn("bg-card border-l-2 pl-2", actorRail) : undefined}
          rowInsetClassName={actorRail ? "-ml-2.5" : undefined}
        />
      </div>
    )
  }

  return (
    <div
      data-ledger-row=""
      data-message-id={message.id}
      data-settling={settling ? "" : undefined}
      className={cn(
        "reveal-host group relative flex items-center gap-2 py-0.5 transition-opacity duration-300",
        railClassName,
        settling && "opacity-70"
      )}
      onContextMenu={
        tombstone
          ? undefined
          : (e) => {
              if (touchCapable) {
                longPress.handlers.onContextMenu(e)
                return
              }
              if (narrow) return
              e.preventDefault()
              setMenuOpen(true)
            }
      }
      {...(touchCapable && !tombstone
        ? {
            onTouchStart: longPress.handlers.onTouchStart,
            onTouchMove: longPress.handlers.onTouchMove,
            onTouchEnd: longPress.handlers.onTouchEnd,
            onTouchCancel: longPress.handlers.onTouchCancel,
          }
        : {})}
    >
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 w-0 border-l-[2px] border-dashed transition-colors duration-300",
          settling ? "border-muted-foreground/40" : "border-transparent"
        )}
      />
      {settling && <span className="sr-only">Still settling — this message may move to another topic</span>}
      {tombstone ? (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {glyph}
          <span className="min-w-0 flex-1 truncate text-xs italic text-muted-foreground">
            <EmojiText>{lead}</EmojiText>
          </span>
        </div>
      ) : (
        <button
          type="button"
          onClick={handleToggle}
          aria-expanded={false}
          className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {glyph}
          <span className="sr-only">{authorName}: </span>
          <span className="min-w-0 flex-1 truncate text-xs text-foreground/85">
            <EmojiText>{lead}</EmojiText>
          </span>
        </button>
      )}
      {!tombstone && artifacts.attachmentCount > 0 && firstAttachment && (
        <button
          type="button"
          onClick={() => {
            if (clickSuppressed()) return
            handleToggle()
            if (isGalleryPreviewableAttachment(firstAttachment)) openMedia(firstAttachment.id)
          }}
          aria-label={`Open ${artifacts.attachmentCount} attachment${artifacts.attachmentCount === 1 ? "" : "s"}`}
          className="flex shrink-0 items-center gap-0.5 rounded px-1 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
        >
          <Paperclip className="size-3" />
          {artifacts.attachmentCount}
        </button>
      )}
      {!tombstone && linkPreview && artifacts.firstLinkLabel && (
        <LedgerLinkChip workspaceId={workspaceId} url={linkPreview.url} label={artifacts.firstLinkLabel} />
      )}
      {time}
      {!tombstone && (
        <div className={cn("reveal-actions-hover-only shrink-0", narrow ? "hidden" : "block")}>
          <MessageContextMenu
            context={menuContext}
            saved={savedForMessage ?? null}
            open={menuOpen}
            onOpenChange={setMenuOpen}
          />
        </div>
      )}
      {overlays}
    </div>
  )
}

export function LedgerBranchRow({
  workspaceId,
  title,
  conversationIds,
  messageIds,
  messageCount,
  lastMessage,
  leadLineLength,
  settling,
  onToggle,
}: {
  workspaceId: string
  title: string
  conversationIds: string[]
  messageIds: string[]
  messageCount: number
  lastMessage: RenderableMessage | null
  leadLineLength: number
  settling: boolean
  onToggle: () => void
}) {
  const { toEmoji } = useWorkspaceEmoji(workspaceId)
  const scopeDrafts = useBoardScopeDraftIndex(workspaceId)
  const subtopicDrafts = useBoardSubtopicDraftIndex(workspaceId)
  const hasDraft =
    conversationIds.some((id) => scopeDrafts.has(boardBranchReplyDraftKey(id))) ||
    messageIds.some((id) => subtopicDrafts.has(id))
  let lead: string | null = null
  if (lastMessage) {
    lead = lastMessage.deletedAt
      ? TOMBSTONE_LEAD
      : ledgerLead(lastMessage.contentMarkdown, leadLineLength, rowArtifacts(lastMessage), toEmoji)
  }
  return (
    <div className="mt-3" data-ledger-branch-row="" data-settling={settling ? "" : undefined}>
      {settling && <span className="sr-only">Still settling — messages here may move to another topic</span>}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={false}
        aria-label={`${title}, ${messageCount} ${messageCount === 1 ? "message" : "messages"}${
          settling ? ", still settling" : ""
        }${hasDraft ? ", unsent draft" : ""}`}
        className={cn(
          "relative flex w-full items-center gap-2 rounded border-l-2 border-muted-foreground/20 py-0.5 pl-2 text-left transition-opacity duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          settling && "opacity-70"
        )}
      >
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0 w-0 border-l-[2px] border-dashed transition-colors duration-300",
            settling ? "border-muted-foreground/40" : "border-transparent"
          )}
        />
        <CornerDownRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="max-w-[45%] shrink truncate text-xs font-medium text-foreground/75">{title}</span>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/70">{messageCount}</span>
        {lead && (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            <EmojiText>{lead}</EmojiText>
          </span>
        )}
        {hasDraft && (
          <span
            aria-hidden
            data-branch-draft-chip=""
            className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground"
          >
            <Pencil className="size-3 shrink-0" />
            Draft
          </span>
        )}
      </button>
    </div>
  )
}

function ledgerLead(
  contentMarkdown: string,
  leadLineLength: number,
  artifacts: { attachmentCount: number },
  toEmoji?: (shortcode: string) => string | null
): string {
  const lead = leadLine(contentMarkdown, leadLineLength, toEmoji)
  if (lead) return lead
  if (artifacts.attachmentCount > 0) return `📎 ${artifacts.attachmentCount}`
  return EMPTY_LEAD
}

function LedgerLinkChip({ workspaceId, url, label }: { workspaceId: string; url: string; label: string }) {
  const navigate = useNavigate()
  const [memoOpen, setMemoOpen] = useState(false)
  const internalPath = resolveInternalAppPath(url)
  const ref = classifyDraftLink(url)
  const memoId = ref?.kind === "memo" ? ref.memoId : null
  if (memoId) {
    return (
      <>
        <button
          type="button"
          onClick={() => setMemoOpen(true)}
          aria-haspopup="dialog"
          className="flex max-w-[10rem] shrink-0 items-center gap-0.5 rounded px-1 text-[10px] text-muted-foreground transition-colors hover:text-foreground"
        >
          <Link2 aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{label}</span>
        </button>
        <MemoPreviewDialog
          open={memoOpen}
          onOpenChange={setMemoOpen}
          workspaceId={workspaceId}
          memoId={memoId}
          fallbackTitle={label}
        />
      </>
    )
  }
  return (
    <a
      href={internalPath ?? url}
      {...(internalPath
        ? {
            onClick: (e: MouseEvent<HTMLAnchorElement>) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              navigate(internalPath)
            },
          }
        : { target: "_blank", rel: "noreferrer" })}
      className="flex max-w-[10rem] shrink-0 items-center gap-0.5 rounded px-1 text-[10px] text-muted-foreground no-underline transition-colors hover:text-foreground"
    >
      <Link2 className="size-3 shrink-0" />
      <span className="truncate">{label}</span>
    </a>
  )
}

export function LedgerEventRow({
  icon,
  label,
  meta,
  href,
  onOpen,
  onToggle,
  expanded,
}: {
  icon: ReactNode
  label: string
  meta?: string
  href?: string
  onOpen?: () => void
  onToggle?: () => void
  expanded?: boolean
}) {
  const content = (
    <>
      <span aria-hidden className="flex size-3 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 truncate">{label}</span>
      {meta && <span className="shrink-0 text-muted-foreground/70">· {meta}</span>}
    </>
  )
  const className = "flex w-full items-center gap-1.5 text-left text-xs text-muted-foreground"
  const interactive = cn(className, "py-0.5")
  if (href)
    return (
      <Link to={href} className={cn(interactive, "no-underline transition-colors hover:text-foreground")}>
        {content}
      </Link>
    )
  if (onOpen)
    return (
      <button
        type="button"
        onClick={onOpen}
        aria-haspopup="dialog"
        className={cn(interactive, "transition-colors hover:text-foreground")}
      >
        {content}
      </button>
    )
  if (!onToggle) return <div className={cn(className, "py-px")}>{content}</div>
  return (
    <button type="button" onClick={onToggle} aria-expanded={expanded ?? false} className={interactive}>
      {content}
    </button>
  )
}

export interface LedgerEventDescriptor {
  key: string
  icon: ReactNode
  label: string
  meta?: string
  href?: string
  onOpen?: () => void
}

export function LedgerEventGroup({
  events,
  expanded,
  onToggle,
}: {
  events: LedgerEventDescriptor[]
  expanded: boolean
  onToggle: () => void
}) {
  const toggle = onToggle
  if (expanded) {
    return (
      <div>
        <LedgerEventRow
          icon={<ChevronDown className="size-3" />}
          label={`${events.length} events`}
          onToggle={toggle}
          expanded
        />
        {events.map((event) => (
          <LedgerEventRow
            key={event.key}
            icon={event.icon}
            label={event.label}
            meta={event.meta}
            href={event.href}
            onOpen={event.onOpen}
          />
        ))}
      </div>
    )
  }
  return (
    <LedgerEventRow
      icon={<ChevronRight className="size-3" />}
      label={`${events.length} events — ${events.map((e) => e.label).join(" · ")}`}
      onToggle={toggle}
      expanded={false}
    />
  )
}
