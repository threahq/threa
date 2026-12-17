import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react"
import {
  Ban,
  Bell,
  BellOff,
  Check,
  FolderPlus,
  Hash,
  Link2,
  ListChecks,
  Loader2,
  Lock,
  MessageSquareText,
  Paperclip,
  Plus,
  Settings,
  Tag,
  Users,
} from "lucide-react"
import { Link } from "react-router-dom"
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip"
import { LabelPicker } from "@/components/labels/label-picker"
import { SectionPicker } from "./section-picker"
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar"
import { MentionIndicator } from "@/components/mention-indicator"
import { ReactionSticker } from "@/components/reaction-sticker"
import { DraftIndicator } from "@/components/draft-indicator"
import { RelativeTime } from "@/components/relative-time"
import { isDraftId, useActors } from "@/hooks"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useInputMode } from "@/hooks/use-input-mode"
import { useSidebarControls } from "@/contexts"
import { useAgentActivityForStream } from "@/stores/agent-activity-store"
import { releaseSidebarThread } from "@/stores/sidebar-held-threads-store"
import { useActiveCallsForStream } from "@/stores/active-calls-store"
import { streamHasMembers } from "@/components/stream-settings/use-stream-members"
import { useSidebarRowOpeners } from "./sidebar-row-openers"
import { cn } from "@/lib/utils"
import { EmojiText } from "@/components/workspace-emoji"
import { streamLabel } from "@/lib/streams"
import { GuestPublicIcon, streamTypeVisual, VISIBILITY_LABELS } from "@/lib/stream-visuals"
import { copyStreamLink } from "@/lib/stream-links"
import { BADGE_CONFIG } from "./config"
import {
  SidebarActionContextMenu,
  SidebarActionDrawer,
  SidebarActionMenu,
  browseStreamsAction,
  streamThreadsAction,
  type SidebarActionItem,
  type SidebarActionPreview,
} from "./sidebar-actions"
import { useSidebarItemDrawer } from "./use-sidebar-item-drawer"
import { useInboxRowHover } from "./use-inbox-row-hover"
import { StreamLabelDots } from "./sidebar-labels"
import { QuickJumpCap, useQuickJumpSlot } from "./quick-jump"
import { truncateContent } from "./utils"
import {
  ENCRYPTED_MESSAGE_PREVIEW_LABEL,
  LabelableResourceTypes,
  StreamTypes,
  Visibilities,
  type AuthorType,
  type StreamWithPreview,
} from "@threahq/types"
import type { StreamItemData } from "./types"
import { boardScopeStreamId, type SidebarBoardMode } from "./board-sidebar-mode"
import type { BoardStreamStats } from "@/hooks/use-board-sidebar-stats"
import { ScratchpadItem } from "./scratchpad-item"
import { useStreamRowPick } from "./stream-pick"
import { StreamHoverCard, useSidebarHoverIntent } from "./stream-hover-card"
import type { UnreadReactionSignal } from "@/sync/unread-counters"

export type BoardTileState = "included" | "excluded" | "neutral"

export function BoardTileToggle({
  state,
  streamName,
  onToggle,
  className,
}: {
  state: BoardTileState
  streamName: string
  onToggle: () => void
  className?: string
}) {
  const included = state === "included"
  const excluded = state === "excluded"
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={included}
      aria-label={included ? `Remove ${streamName} from board filter` : `Add ${streamName} to board filter`}
      className={cn(
        "absolute z-10 flex h-4 w-4 items-center justify-center rounded-full border ring-2 ring-sidebar transition-colors",
        included && "border-primary bg-primary text-primary-foreground",
        excluded && "border-destructive bg-background text-destructive",
        !included && !excluded && "reveal-actions border-border bg-background text-muted-foreground",
        className
      )}
    >
      {included && <Check className="h-2.5 w-2.5" />}
      {excluded && <Ban className="h-2.5 w-2.5" />}
      {!included && !excluded && <Plus className="h-2.5 w-2.5" />}
    </button>
  )
}

export function InboxRowClearButton({ onClear, keyHint }: { onClear: () => void; keyHint?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onClear()
          }}
          aria-label="Settle"
          data-reveal-over
          className="reveal-actions-hover-only absolute right-9 top-1 z-10 flex h-6 w-6 items-center justify-center rounded hover:bg-muted"
        >
          <Check className="h-3.5 w-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium">Settle</span>
          {keyHint && <span className="text-muted-foreground">{keyHint}</span>}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}

export function StreamRowTrailing({
  streamId,
  mentionCount,
  hasDraft,
  isActive,
  children,
}: {
  streamId: string
  mentionCount: number
  hasDraft: boolean
  isActive: boolean
  children?: ReactNode
}) {
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1.5">
      {children}
      {hasDraft && !isActive && <DraftIndicator />}
      <MentionIndicator count={mentionCount} />
      <span className="reveal-yield flex min-w-3.5 justify-end">
        <StreamLabelDots streamId={streamId} />
      </span>
    </div>
  )
}

export function InboxRowSwipeReveal({ active, locked }: { active: boolean; locked: boolean }) {
  if (!active) return null
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-y-0 left-0 flex items-center justify-center overflow-hidden"
      data-swipe-follow
      style={{ width: "var(--swipe-x)" }}
    >
      <Check className={cn("h-5 w-5 shrink-0 transition-colors", locked ? "text-primary" : "text-muted-foreground")} />
    </div>
  )
}

export function BoardStatsLine({ stats }: { stats: BoardStreamStats | null }) {
  if (!stats) return null
  if (stats.topics === 0) {
    return <div className="truncate text-xs text-muted-foreground">No topics yet</div>
  }
  return (
    <div className="truncate text-xs text-muted-foreground">
      {stats.topics} {stats.topics === 1 ? "topic" : "topics"}
    </div>
  )
}

export function BoardTopicCount({ stats }: { stats: BoardStreamStats | null }) {
  if (!stats || stats.topics === 0) return null
  const label = `${stats.topics} ${stats.topics === 1 ? "topic" : "topics"}`
  return (
    <span className="text-[11px] tabular-nums text-muted-foreground/70" title={label} aria-label={label}>
      {stats.topics}
    </span>
  )
}

interface StreamItemAvatarProps {
  icon: ReactNode
  className: string
  avatarUrl?: string
  avatarAlt?: string
  badge?: { icon: typeof Hash; color: string } | null
  decoration?: { icon: typeof Hash; color: string; ariaLabel?: string } | null
  agentActive?: boolean
  callActive?: boolean
  dense?: boolean
  workspaceId: string
  reaction?: UnreadReactionSignal
}

export function AgentActivityDot() {
  return (
    <span
      role="img"
      aria-label="Agent working"
      className="absolute -top-1 -right-1 inline-flex h-2.5 w-2.5 items-center justify-center rounded-full bg-background"
    >
      <span className="absolute inline-flex h-1.5 w-1.5 rounded-full bg-primary opacity-60 animate-activity-pulse" />
      <span className="relative inline-block h-1.5 w-1.5 rounded-full bg-primary" />
    </span>
  )
}

export function CallActivityDot() {
  return (
    <span
      role="img"
      aria-label="Call in progress"
      className="absolute -top-1 -right-1 inline-flex h-2.5 w-2.5 items-center justify-center rounded-full bg-background"
    >
      <span className="absolute inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500 opacity-60 animate-activity-pulse" />
      <span className="relative inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
    </span>
  )
}

export function AgentActivityPreviewLine({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-1.5 text-xs text-primary">
      <Loader2 aria-hidden className="h-3 w-3 shrink-0 animate-spin" />
      <span className="truncate">{label}</span>
    </div>
  )
}

export function agentActivityLabel(personaName: string | undefined, count: number): string {
  if (count > 1) return `${count} agents working…`
  return `${personaName ?? "Agent"} is working…`
}

export function StreamItemAvatar({
  icon,
  className,
  avatarUrl,
  avatarAlt,
  badge,
  decoration,
  agentActive,
  callActive,
  dense = false,
  workspaceId,
  reaction,
}: StreamItemAvatarProps) {
  const sticker = reaction && (
    <ReactionSticker workspaceId={workspaceId} reaction={reaction} placement="icon" compact={dense} />
  )
  const tileSize = dense ? "w-5 h-5 rounded-md [&>svg]:h-3 [&>svg]:w-3" : "w-8 h-8 rounded-lg"
  let slot = null
  if (callActive) slot = <CallActivityDot />
  else if (agentActive) slot = <AgentActivityDot />
  else if (decoration) slot = <AvatarDecoration {...decoration} />
  if (badge && avatarUrl) {
    return (
      <div className={cn(tileSize, "flex items-center justify-center flex-shrink-0 relative bg-muted")}>
        <MessageSquareText className="h-3.5 w-3.5 text-muted-foreground" />
        <Avatar className="absolute -top-1 -left-1 h-3.5 w-3.5 rounded-full border border-border">
          <AvatarImage src={avatarUrl} alt={avatarAlt ?? "User avatar"} />
          <AvatarFallback className="rounded-full text-[6px]">
            <badge.icon className="h-2 w-2" />
          </AvatarFallback>
        </Avatar>
        {slot}
        {sticker}
      </div>
    )
  }

  let content = icon
  if (avatarUrl) {
    content = (
      <Avatar className={dense ? "h-5 w-5 rounded-md" : "h-8 w-8 rounded-lg"}>
        <AvatarImage src={avatarUrl} alt={avatarAlt ?? "User avatar"} />
        <AvatarFallback className={dense ? "rounded-md" : "rounded-lg"}>{icon}</AvatarFallback>
      </Avatar>
    )
  } else if (badge) {
    content = <MessageSquareText className="h-3.5 w-3.5 text-muted-foreground" />
  }

  return (
    <div
      className={cn(
        tileSize,
        "flex items-center justify-center flex-shrink-0 relative",
        badge ? "bg-muted" : className
      )}
    >
      {content}
      {badge && (
        <div
          className={cn(
            "absolute -top-1 -left-1 w-3.5 h-3.5 rounded-full bg-background border border-border flex items-center justify-center",
            badge.color
          )}
        >
          <badge.icon className="h-2 w-2" />
        </div>
      )}
      {slot}
      {sticker}
    </div>
  )
}

function AvatarDecoration({ icon: Icon, color, ariaLabel }: { icon: typeof Hash; color: string; ariaLabel?: string }) {
  return (
    <div
      aria-label={ariaLabel}
      role={ariaLabel ? "img" : undefined}
      className={cn(
        "absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-background border border-border flex items-center justify-center",
        color
      )}
    >
      <Icon className="h-2 w-2" />
    </div>
  )
}

interface StreamItemPreviewProps {
  preview: StreamWithPreview["lastMessagePreview"]
  getActorName: (actorId: string | null, actorType: AuthorType | null) => string
  toEmoji?: (shortcode: string) => string | null
  compact: boolean
  showPreviewOnHover: boolean
  isTouch: boolean
  e2eEnabled?: boolean
}

export function StreamItemPreview({
  preview,
  getActorName,
  toEmoji,
  compact,
  showPreviewOnHover,
  isTouch,
  e2eEnabled,
}: StreamItemPreviewProps) {
  if (!preview?.content) return compact ? null : <div aria-hidden className="h-4" />

  const hoverPreview = compact && showPreviewOnHover && !isTouch

  return (
    <div
      className={cn(
        "flex items-center gap-1.5 text-xs text-muted-foreground transition-opacity duration-150",
        compact && !hoverPreview && "hidden",
        hoverPreview && "absolute left-0 right-0 top-full z-10 opacity-0 group-hover:opacity-100"
      )}
      aria-hidden={hoverPreview ? "true" : undefined}
    >
      <span className="truncate flex-1">
        <EmojiText>
          {e2eEnabled
            ? `${getActorName(preview.authorId, preview.authorType)}: ${ENCRYPTED_MESSAGE_PREVIEW_LABEL}`
            : `${getActorName(preview.authorId, preview.authorType)}: ${truncateContent(preview.content, 50, toEmoji)}`}
        </EmojiText>
      </span>
      <RelativeTime date={preview.createdAt} className="flex-shrink-0" />
    </div>
  )
}

interface StreamItemProps {
  workspaceId: string
  stream: StreamItemData
  isActive: boolean
  unreadCount: number
  mentionCount: number
  threadRoot?: StreamItemData | null
  compact?: boolean
  showPreviewOnHover?: boolean
  homeHint?: string
  boardMode?: SidebarBoardMode | null
  isInboxRow?: boolean
  onClearFromInbox?: () => void
  onInboxHoverChange?: (hovering: boolean) => void
  clearInboxKeyHint?: string
}

export function StreamItem({
  workspaceId,
  stream,
  isActive,
  unreadCount,
  mentionCount,
  threadRoot,
  compact = false,
  showPreviewOnHover = false,
  homeHint,
  boardMode,
  isInboxRow,
  onClearFromInbox,
  onInboxHoverChange,
  clearInboxKeyHint,
}: StreamItemProps) {
  const { getActorName, getActorAvatar } = useActors(workspaceId)
  const { toEmoji } = useWorkspaceEmoji(workspaceId)
  const { openStreamSettings, openStreamMembers, openExplorer, openOutcomes } = useSidebarRowOpeners()
  const hasMembers = streamHasMembers(stream)
  const { collapseOnMobile } = useSidebarControls()
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [sectionPickerOpen, setSectionPickerOpen] = useState(false)
  const itemRef = useRef<HTMLAnchorElement>(null)
  const { handlePointerEnter: handleInboxHoverEnter, handlePointerLeave: handleInboxHoverLeave } =
    useInboxRowHover(onInboxHoverChange)
  const hasUnread = unreadCount > 0
  const onClearHeldThread = useMemo(
    () => (stream.held && !boardMode ? () => releaseSidebarThread(workspaceId, stream.id) : undefined),
    [stream.held, boardMode, workspaceId, stream.id]
  )
  const onClearRow = isInboxRow ? onClearFromInbox : onClearHeldThread
  const isHeld = (!!isInboxRow && !hasUnread) || !!onClearHeldThread
  const preview = stream.lastMessagePreview
  const isVirtualDraft = isDraftId(stream.id)
  const agentSessions = useAgentActivityForStream(workspaceId, stream.id)
  const agentActive = agentSessions.length > 0
  const callStreamId = stream.type === StreamTypes.THREAD && stream.rootStreamId ? stream.rootStreamId : stream.id
  const callActive = useActiveCallsForStream(workspaceId, callStreamId).length > 0

  const { Icon: TypeIcon, tileClassName } = streamTypeVisual(stream.type)
  const avatar = { icon: <TypeIcon className="h-3.5 w-3.5" />, className: tileClassName }
  const name = streamLabel(stream, "sidebar")
  const dmPeerAvatar = stream.dmPeerUserId ? getActorAvatar(stream.dmPeerUserId, "user") : null

  const isTreeChild = !!stream.treeParentId
  const threadRootContext = threadRoot && !isTreeChild ? streamLabel(threadRoot, "sidebar") : null

  const threadBadge = (() => {
    if (isTreeChild || !threadRoot?.type) return null
    const config = BADGE_CONFIG[threadRoot.type]
    return config ?? null
  })()

  const isE2e = !!stream.e2eEnabled
  const boardScopeId = boardScopeStreamId(stream)
  const boardScopable = !!boardMode && stream.type !== StreamTypes.THREAD && !isE2e
  const boardIncluded = boardScopable && boardMode.includedStreamIds.has(boardScopeId)
  const boardExcluded = boardScopable && boardMode.excludedStreamIds.has(boardScopeId)
  const boardMuted = boardScopable && boardMode.mutedStreamIds.has(boardScopeId)
  let boardTileState: BoardTileState = "neutral"
  if (boardIncluded) boardTileState = "included"
  else if (boardExcluded) boardTileState = "excluded"

  const boardActions = useMemo<SidebarActionItem[]>(() => {
    if (!boardMode) return []
    const items: SidebarActionItem[] = []
    if (boardScopable) {
      items.push(
        {
          id: "board-filter",
          label: boardIncluded ? "Remove from filter" : "Add to filter",
          icon: Plus,
          onSelect: () => boardMode.applyInclude(boardScopeId),
        },
        {
          id: "board-exclude",
          label: boardExcluded ? "Include again" : "Exclude from board",
          icon: Ban,
          onSelect: () => boardMode.applyExclude(boardScopeId),
        },
        {
          id: "board-mute",
          label: boardMuted ? "Unmute on board" : "Mute on board",
          icon: boardMuted ? Bell : BellOff,
          onSelect: () => boardMode.setMuted(boardScopeId, !boardMuted),
        }
      )
    }
    items.push({
      id: "board-open-timeline",
      label: "Open timeline",
      icon: MessageSquareText,
      href: `/w/${workspaceId}/s/${stream.id}`,
    })
    return items
  }, [boardMode, boardScopable, boardIncluded, boardExcluded, boardMuted, boardScopeId, workspaceId, stream.id])

  const actions = useMemo<SidebarActionItem[]>(() => {
    const base: SidebarActionItem[] = isVirtualDraft
      ? []
      : [
          {
            id: "settings",
            label: "Settings",
            icon: Settings,
            onSelect: () => openStreamSettings(stream.id),
          },
          ...(hasMembers
            ? [{ id: "members", label: "Members", icon: Users, onSelect: () => openStreamMembers(stream.id) }]
            : []),
          {
            id: "labels",
            label: "Labels…",
            icon: Tag,
            onSelect: () => setLabelPickerOpen(true),
          },
          {
            id: "copy-link",
            label: "Copy link",
            icon: Link2,
            onSelect: () => void copyStreamLink(workspaceId, stream.id),
          },
          {
            id: "browse-files",
            label: "Browse files…",
            icon: Paperclip,
            onSelect: () => openExplorer({ streamIds: [stream.id] }),
          },
          ...(stream.type === StreamTypes.THREAD
            ? []
            : [streamThreadsAction(workspaceId, stream.id, collapseOnMobile)]),
          {
            id: "view-outcomes",
            label: "Agent agenda…",
            icon: ListChecks,
            onSelect: () => openOutcomes({ streamIds: [stream.id] }),
          },
          {
            id: "add-to-section",
            label: "Add to section…",
            icon: FolderPlus,
            onSelect: () => setSectionPickerOpen(true),
          },
        ]
    const withClear = onClearRow
      ? [{ id: "clear-inbox", label: "Settle", icon: Check, onSelect: onClearRow } satisfies SidebarActionItem, ...base]
      : base
    const browse = {
      ...browseStreamsAction(workspaceId, collapseOnMobile),
      separatorBefore: withClear.length > 0 || boardActions.length > 0,
    }
    if (boardActions.length === 0) return [...withClear, browse]
    return [...boardActions, ...withClear.map((a, i) => (i === 0 ? { ...a, separatorBefore: true } : a)), browse]
  }, [
    isVirtualDraft,
    openStreamSettings,
    openStreamMembers,
    hasMembers,
    openExplorer,
    openOutcomes,
    stream.id,
    stream.type,
    workspaceId,
    boardActions,
    onClearRow,
    collapseOnMobile,
  ])

  let drawerPreview: SidebarActionPreview | null = null
  if (preview?.content) {
    drawerPreview = {
      authorName: getActorName(preview.authorId, preview.authorType),
      content: truncateContent(preview.content, 140, toEmoji),
      createdAt: preview.createdAt,
    }
  } else if (stream.type === StreamTypes.DM) {
    drawerPreview = {
      content: "No messages yet",
    }
  }

  const hasPreviewOnlyDrawer = stream.type === StreamTypes.DM && drawerPreview !== null
  const canOpenDrawer = actions.length > 0 || hasPreviewOnlyDrawer
  const { drawerOpen, setDrawerOpen, handleClick, touchCapable, longPress, touchHandlers, swipe } =
    useSidebarItemDrawer({
      canOpenDrawer,
      collapseOnMobile,
      onSwipeRight: onClearRow,
    })
  const isTouchInput = useInputMode() === "touch"

  const dense = compact && !isTouchInput
  const hover = useSidebarHoverIntent(dense && !isVirtualDraft)
  const showHoverPreview = compact && showPreviewOnHover && !dense && !isTouchInput && !!preview?.content
  const quickJump = useQuickJumpSlot(stream.id)
  const pickRow = useStreamRowPick()

  if (stream.type === StreamTypes.SCRATCHPAD) {
    return (
      <ScratchpadItem
        workspaceId={workspaceId}
        stream={stream}
        isActive={isActive}
        unreadCount={unreadCount}
        mentionCount={mentionCount}
        compact={compact}
        showPreviewOnHover={showPreviewOnHover}
        homeHint={homeHint}
        boardMode={boardMode}
        isInboxRow={isInboxRow}
        onClearFromInbox={onClearFromInbox}
        onInboxHoverChange={onInboxHoverChange}
        clearInboxKeyHint={clearInboxKeyHint}
      />
    )
  }

  const timelineHref = `/w/${workspaceId}/s/${stream.id}`
  const rowTo = boardMode && !isE2e ? boardMode.focusHref(boardScopeId) : timelineHref
  const handleRowClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (boardScopable && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      boardMode.applyInclude(boardScopeId)
      return
    }
    hover.close()
    handleClick(e)
    pickRow(e, stream.id)
  }
  let boardStatusLine: string | null = null
  if (isE2e && boardMode) boardStatusLine = "Not on the board"
  else if (boardMuted && !boardIncluded) boardStatusLine = "Muted on the board"
  const boardDimmed = boardExcluded || (boardMuted && !boardIncluded) || (isE2e && !!boardMode)

  let previewNode: ReactNode
  if (dense && boardMode) {
    previewNode = null
  } else if (boardStatusLine) {
    previewNode = <div className="text-xs text-muted-foreground">{boardStatusLine}</div>
  } else if (boardMode) {
    previewNode = <BoardStatsLine stats={boardMode.statsForStream(boardScopeId)} />
  } else if (agentActive && !compact) {
    previewNode = (
      <AgentActivityPreviewLine label={agentActivityLabel(agentSessions[0]?.personaName, agentSessions.length)} />
    )
  } else {
    previewNode = (
      <StreamItemPreview
        preview={preview}
        getActorName={getActorName}
        toEmoji={toEmoji}
        compact={compact}
        showPreviewOnHover={showPreviewOnHover && !dense}
        isTouch={isTouchInput}
        e2eEnabled={stream.e2eEnabled}
      />
    )
  }

  return (
    <>
      <SidebarActionContextMenu actions={actions} disabled={isTouchInput} focusRef={itemRef}>
        <div
          data-swipe-host
          className={cn("group reveal-host relative", swipe.isSwiping && "overflow-hidden")}
          onPointerEnter={(event) => {
            hover.onPointerEnter(event)
            if (isInboxRow) handleInboxHoverEnter()
          }}
          onPointerLeave={(event) => {
            hover.onPointerLeave(event)
            if (isInboxRow) handleInboxHoverLeave()
          }}
        >
          <InboxRowSwipeReveal active={swipe.isSwiping} locked={swipe.isLocked} />
          <StreamHoverCard
            hover={hover}
            workspaceId={workspaceId}
            stream={stream}
            unreadCount={unreadCount}
            onClearFromInbox={isInboxRow ? onClearFromInbox : undefined}
          >
            <Link
              ref={itemRef}
              to={rowTo}
              aria-current={isActive ? "page" : undefined}
              aria-keyshortcuts={quickJump?.keyshortcut}
              onClick={handleRowClick}
              {...touchHandlers}
              data-swipe-follow
              style={swipe.isSwiping ? { transform: "translateX(var(--swipe-x))" } : undefined}
              className={cn(
                "flex items-stretch rounded-lg text-sm transition-colors",
                isActive || boardIncluded ? "bg-primary/10" : "hover:bg-muted/50",
                boardDimmed && "opacity-50",
                isTouchInput && canOpenDrawer && "select-none",
                longPress.isPressed && "opacity-70 transition-opacity duration-100"
              )}
            >
              <div
                className={cn(
                  "flex items-center flex-1 min-w-0 px-2",
                  dense ? "gap-2 py-1.5" : "gap-2.5 py-2",
                  isHeld && "opacity-60"
                )}
              >
                <StreamItemAvatar
                  dense={dense}
                  icon={avatar.icon}
                  className={avatar.className}
                  avatarUrl={isTreeChild ? undefined : dmPeerAvatar?.avatarUrl}
                  avatarAlt={name}
                  badge={threadBadge}
                  agentActive={agentActive}
                  callActive={callActive}
                  workspaceId={workspaceId}
                  reaction={boardScopable ? undefined : stream.unreadReaction}
                />

                <div
                  className={cn(
                    "relative flex flex-col flex-1 min-w-0 gap-0.5 transition-transform duration-150",
                    showHoverPreview && "group-hover:-translate-y-[0.3125rem]"
                  )}
                >
                  <div className={cn("flex items-center gap-2", !isTouchInput && "pr-8")}>
                    <span
                      className={cn(
                        "truncate text-sm",
                        hasUnread ? "font-semibold" : "font-medium",
                        (threadRootContext || homeHint) && "text-muted-foreground/60"
                      )}
                    >
                      {threadRootContext || homeHint ? (
                        <span className="text-foreground">
                          <EmojiText>{name}</EmojiText>
                        </span>
                      ) : (
                        <EmojiText>{name}</EmojiText>
                      )}
                      {threadRootContext && <span className="font-normal text-xs"> · {threadRootContext}</span>}
                      {!threadRootContext && homeHint && <span className="font-normal text-xs"> · {homeHint}</span>}
                    </span>
                    {stream.type === StreamTypes.CHANNEL && stream.visibility === Visibilities.PRIVATE && (
                      <Lock className="h-3 w-3 shrink-0 text-muted-foreground/60" />
                    )}
                    {stream.type === StreamTypes.CHANNEL && stream.visibility === Visibilities.GUEST_PUBLIC && (
                      <GuestPublicIcon
                        className="h-3 w-3 shrink-0 text-muted-foreground/60"
                        aria-label={VISIBILITY_LABELS.guest_public}
                      />
                    )}
                    {boardMuted && (
                      <BellOff className="h-3 w-3 shrink-0 text-muted-foreground/60" aria-label="Muted on the board" />
                    )}
                    <StreamRowTrailing
                      streamId={stream.id}
                      mentionCount={mentionCount}
                      hasDraft={!!stream.hasLoadedDraft}
                      isActive={isActive}
                    >
                      {dense && boardMode && boardScopeId === stream.id && (
                        <BoardTopicCount stats={boardMode.statsForStream(boardScopeId)} />
                      )}
                    </StreamRowTrailing>
                  </div>
                  {previewNode}
                </div>
              </div>
            </Link>
          </StreamHoverCard>

          {boardScopable && (
            <BoardTileToggle
              state={boardTileState}
              streamName={name}
              onToggle={() => boardMode.applyInclude(boardScopeId)}
              className={dense ? "left-5 top-[calc(50%+0.125rem)]" : "left-7 top-[calc(50%+0.25rem)]"}
            />
          )}

          {quickJump ? (
            <QuickJumpCap slot={quickJump.slot} />
          ) : (
            <SidebarActionMenu actions={actions} ariaLabel="Stream actions" />
          )}
          {onClearRow && !isTouchInput && (
            <InboxRowClearButton onClear={onClearRow} keyHint={isInboxRow ? clearInboxKeyHint : undefined} />
          )}
        </div>
      </SidebarActionContextMenu>
      {labelPickerOpen && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.STREAM}
          resourceId={stream.id}
          open
          onOpenChange={setLabelPickerOpen}
        />
      )}
      {sectionPickerOpen && (
        <SectionPicker workspaceId={workspaceId} streamId={stream.id} open onOpenChange={setSectionPickerOpen} />
      )}
      {touchCapable && canOpenDrawer && (
        <SidebarActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          actions={actions}
          streamName={name}
          title={`Actions for ${name}`}
          description="Choose an action for this stream."
          preview={drawerPreview}
        />
      )}
    </>
  )
}
