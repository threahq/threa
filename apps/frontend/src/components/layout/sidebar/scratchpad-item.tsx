import { useCallback, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react"
import {
  Archive,
  BotIcon,
  Check,
  FolderPlus,
  Link2,
  AgendaIcon,
  Lock,
  Paperclip,
  SettingsIcon,
  Tag,
  Users,
} from "@/components/icons"
import { Link, useNavigate } from "react-router-dom"
import { LabelPicker } from "@/components/labels/label-picker"
import { SectionPicker } from "./section-picker"
import { isDraftId, useActors, useArchiveStream, useDraftScratchpads } from "@/hooks"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useInputMode } from "@/hooks/use-input-mode"
import { useSidebarControls } from "@/contexts"
import { streamHasMembers } from "@/components/stream-settings/use-stream-members"
import { useSidebarRowOpeners } from "./sidebar-row-openers"
import { Skeleton } from "@/components/ui/skeleton"
import { EmojiText } from "@/components/workspace-emoji"
import { cn } from "@/lib/utils"
import { streamLabel } from "@/lib/streams"
import { copyStreamLink } from "@/lib/stream-links"
import { CompanionModes, LabelableResourceTypes, StreamTypes } from "@threahq/types"
import { STREAM_ICONS } from "@/lib/stream-visuals"
import {
  SidebarActionContextMenu,
  SidebarActionDrawer,
  SidebarActionMenu,
  browseStreamsAction,
  type SidebarActionItem,
  type SidebarActionPreview,
} from "./sidebar-actions"
import {
  StreamItemAvatar,
  StreamItemPreview,
  AgentActivityPreviewLine,
  agentActivityLabel,
  InboxRowClearButton,
  InboxRowSwipeReveal,
  StreamRowTrailing,
} from "./stream-item"
import { useAgentActivityForStream } from "@/stores/agent-activity-store"
import { QuickJumpCap, useQuickJumpSlot } from "./quick-jump"
import { useSidebarItemDrawer } from "./use-sidebar-item-drawer"
import { useInboxRowHover } from "./use-inbox-row-hover"
import { StreamHoverCard, useSidebarHoverIntent } from "./stream-hover-card"
import { truncateContent } from "./utils"
import type { StreamItemData } from "./types"
import { useStreamRowPick } from "./stream-pick"

const ScratchpadGlyph = STREAM_ICONS[StreamTypes.SCRATCHPAD]

interface ScratchpadItemProps {
  workspaceId: string
  stream: StreamItemData
  isActive: boolean
  unreadCount: number
  mentionCount: number
  compact?: boolean
  showPreviewOnHover?: boolean
  homeHint?: string
  isInboxRow?: boolean
  onClearFromInbox?: () => void
  onInboxHoverChange?: (hovering: boolean) => void
  clearInboxKeyHint?: string
}

export function ScratchpadItem({
  workspaceId,
  stream: streamWithPreview,
  isActive,
  unreadCount,
  mentionCount,
  compact = false,
  showPreviewOnHover = false,
  homeHint,
  isInboxRow,
  onClearFromInbox,
  onInboxHoverChange,
  clearInboxKeyHint,
}: ScratchpadItemProps) {
  const navigate = useNavigate()
  const archiveStream = useArchiveStream(workspaceId)
  const { deleteScratchpad } = useDraftScratchpads(workspaceId)
  const { getActorName } = useActors(workspaceId)
  const { toEmoji } = useWorkspaceEmoji(workspaceId)
  const { openStreamSettings, openStreamMembers, openExplorer, openOutcomes } = useSidebarRowOpeners()
  const { collapseOnMobile } = useSidebarControls()
  const itemRef = useRef<HTMLAnchorElement>(null)
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [sectionPickerOpen, setSectionPickerOpen] = useState(false)
  const { handlePointerEnter: handleInboxHoverEnter, handlePointerLeave: handleInboxHoverLeave } =
    useInboxRowHover(onInboxHoverChange)
  const hasUnread = unreadCount > 0
  const isHeld = !!isInboxRow && !hasUnread
  const isDraft = isDraftId(streamWithPreview.id)
  const agentSessions = useAgentActivityForStream(workspaceId, streamWithPreview.id)
  const agentActive = agentSessions.length > 0

  const name = streamLabel(streamWithPreview, "sidebar")
  const nameDecrypting = streamWithPreview.nameDecrypting ?? false
  const preview = streamWithPreview.lastMessagePreview

  const handleArchive = useCallback(async () => {
    if (isDraft) {
      await deleteScratchpad(streamWithPreview.id)
      if (isActive) {
        navigate(`/w/${workspaceId}`)
      }
    } else {
      await archiveStream.mutateAsync(streamWithPreview.id)
    }
  }, [archiveStream, deleteScratchpad, isActive, isDraft, navigate, streamWithPreview.id, workspaceId])

  const actions = useMemo<SidebarActionItem[]>(() => {
    const clearInbox: SidebarActionItem[] =
      isInboxRow && onClearFromInbox
        ? [{ id: "clear-inbox", label: "Settle", icon: Check, onSelect: onClearFromInbox }]
        : []
    return [
      ...clearInbox,
      ...(!isDraft
        ? [
            {
              id: "settings",
              label: "Settings",
              icon: SettingsIcon,
              onSelect: () => openStreamSettings(streamWithPreview.id),
              separatorBefore: clearInbox.length > 0,
            } satisfies SidebarActionItem,
            ...(streamHasMembers(streamWithPreview)
              ? [
                  {
                    id: "members",
                    label: "Members",
                    icon: Users,
                    onSelect: () => openStreamMembers(streamWithPreview.id),
                  } satisfies SidebarActionItem,
                ]
              : []),
            {
              id: "labels",
              label: "Labels…",
              icon: Tag,
              onSelect: () => setLabelPickerOpen(true),
            } satisfies SidebarActionItem,
            {
              id: "copy-link",
              label: "Copy link",
              icon: Link2,
              onSelect: () => void copyStreamLink(workspaceId, streamWithPreview.id),
            } satisfies SidebarActionItem,
            {
              id: "browse-files",
              label: "Browse files…",
              icon: Paperclip,
              onSelect: () => openExplorer({ streamIds: [streamWithPreview.id] }),
            } satisfies SidebarActionItem,
            {
              id: "view-outcomes",
              label: "Agent agenda…",
              icon: AgendaIcon,
              onSelect: () => openOutcomes({ streamIds: [streamWithPreview.id] }),
            } satisfies SidebarActionItem,
            {
              id: "add-to-section",
              label: "Add to section…",
              icon: FolderPlus,
              onSelect: () => setSectionPickerOpen(true),
            } satisfies SidebarActionItem,
          ]
        : []),
      {
        ...browseStreamsAction(workspaceId, collapseOnMobile),
        separatorBefore: !isDraft || clearInbox.length > 0,
      },
      {
        id: "archive",
        label: isDraft ? "Delete" : "Archive",
        icon: Archive,
        onSelect: handleArchive,
        variant: "destructive",
        separatorBefore: true,
      },
    ]
  }, [
    handleArchive,
    isDraft,
    openStreamSettings,
    openStreamMembers,
    openExplorer,
    openOutcomes,
    streamWithPreview.id,
    workspaceId,
    isInboxRow,
    onClearFromInbox,
    collapseOnMobile,
  ])

  const drawerPreview: SidebarActionPreview | null =
    preview && preview.content
      ? {
          authorName: getActorName(preview.authorId, preview.authorType),
          content: truncateContent(preview.content, 140, toEmoji),
          createdAt: preview.createdAt,
        }
      : null

  const { drawerOpen, setDrawerOpen, handleClick, touchCapable, longPress, touchHandlers, swipe } =
    useSidebarItemDrawer({
      canOpenDrawer: actions.length > 0,
      collapseOnMobile,
      onSwipeRight: isInboxRow ? onClearFromInbox : undefined,
    })
  const isTouchInput = useInputMode() === "touch"

  const dense = compact && !isTouchInput
  const hover = useSidebarHoverIntent(dense && !isDraft)
  const showHoverPreview = compact && showPreviewOnHover && !dense && !isTouchInput && !!preview?.content
  const quickJump = useQuickJumpSlot(streamWithPreview.id)

  let decoration: { icon: typeof Lock; color: string; ariaLabel: string } | null = null
  if (streamWithPreview.e2eEnabled) {
    decoration = { icon: Lock, color: "text-muted-foreground", ariaLabel: "Encrypted scratchpad" }
  } else if (streamWithPreview.companionMode === CompanionModes.ON) {
    decoration = { icon: BotIcon, color: "text-primary", ariaLabel: "AI companion attached" }
  }

  const pickRow = useStreamRowPick()
  const handleRowClick = (e: MouseEvent<HTMLAnchorElement>) => {
    hover.close()
    handleClick(e)
    pickRow(e, streamWithPreview.id)
  }
  let previewNode: ReactNode
  if (agentActive && !compact) {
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
        e2eEnabled={streamWithPreview.e2eEnabled}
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
            stream={streamWithPreview}
            unreadCount={unreadCount}
            onClearFromInbox={isInboxRow ? onClearFromInbox : undefined}
          >
            <Link
              ref={itemRef}
              to={`/w/${workspaceId}/s/${streamWithPreview.id}`}
              aria-current={isActive ? "page" : undefined}
              aria-keyshortcuts={quickJump?.keyshortcut}
              onClick={handleRowClick}
              {...touchHandlers}
              data-swipe-follow
              style={swipe.isSwiping ? { transform: "translateX(var(--swipe-x))" } : undefined}
              className={cn(
                "flex items-stretch rounded-control text-sm transition-colors",
                isActive ? "bg-primary/10" : "hover:bg-row-hover",
                isTouchInput && actions.length > 0 && "select-none",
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
                  icon={<ScratchpadGlyph className="h-3.5 w-3.5" />}
                  className="bg-primary/10 text-primary"
                  decoration={decoration}
                  agentActive={agentActive}
                  workspaceId={workspaceId}
                  reaction={streamWithPreview.unreadReaction}
                />

                <div
                  className={cn(
                    "relative flex flex-col flex-1 min-w-0 gap-0.5 transition-transform duration-150",
                    showHoverPreview && "group-hover:-translate-y-[0.3125rem]"
                  )}
                >
                  <div className={cn("flex items-center gap-2", !isTouchInput && "pr-8")}>
                    {nameDecrypting ? (
                      <Skeleton className="h-4 w-28" />
                    ) : (
                      <span className={cn("truncate text-sm", hasUnread ? "font-semibold" : "font-medium")}>
                        <EmojiText>{name}</EmojiText>
                        {isDraft && <span className="ml-1.5 text-xs text-muted-foreground font-normal">(draft)</span>}
                        {homeHint && (
                          <span className="ml-1 text-xs text-muted-foreground font-normal"> {homeHint}</span>
                        )}
                      </span>
                    )}
                    <StreamRowTrailing
                      streamId={streamWithPreview.id}
                      mentionCount={mentionCount}
                      hasDraft={!!streamWithPreview.hasLoadedDraft}
                      isActive={isActive}
                    />
                  </div>
                  {previewNode}
                </div>
              </div>
            </Link>
          </StreamHoverCard>

          {quickJump ? (
            <QuickJumpCap slot={quickJump.slot} />
          ) : (
            <SidebarActionMenu actions={actions} ariaLabel="Stream actions" />
          )}
          {isInboxRow && onClearFromInbox && !isTouchInput && (
            <InboxRowClearButton onClear={onClearFromInbox} keyHint={clearInboxKeyHint} />
          )}
        </div>
      </SidebarActionContextMenu>
      {labelPickerOpen && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.STREAM}
          resourceId={streamWithPreview.id}
          open
          onOpenChange={setLabelPickerOpen}
        />
      )}
      {sectionPickerOpen && (
        <SectionPicker
          workspaceId={workspaceId}
          streamId={streamWithPreview.id}
          open
          onOpenChange={setSectionPickerOpen}
        />
      )}
      {touchCapable && actions.length > 0 && (
        <SidebarActionDrawer
          open={drawerOpen}
          onOpenChange={setDrawerOpen}
          actions={actions}
          streamName={isDraft ? `${name} (draft)` : name}
          title={`Actions for ${name}`}
          description="Choose an action for this stream."
          preview={drawerPreview}
        />
      )}
    </>
  )
}
