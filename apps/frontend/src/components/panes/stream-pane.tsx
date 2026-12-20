import { useState, useRef, useEffect } from "react"
import { toast } from "sonner"
import { useNavigate, useParams, useSearchParams } from "react-router-dom"
import {
  AppWindow,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Archive,
  Search,
  Phone,
  PhoneForwarded,
  Video,
  CornerDownRight,
  Paperclip,
  SlidersHorizontal,
  Lock,
  Tag,
  Users,
  Link2,
  Layers,
  PanelRight,
  ChevronDown,
  UserRound,
  MessageSquareDashed,
  FilePlus,
} from "lucide-react"
import { ScratchpadAgentPill } from "@/components/stream-settings/agent-pill"
import { agentConnectionLabel } from "@/components/stream-settings/companion-agent-select"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { EmojiText } from "@/components/workspace-emoji"
import { SidebarActionMenu, type SidebarActionItem } from "@/components/layout/sidebar/sidebar-actions"
import { cn } from "@/lib/utils"
import { useElementWidth } from "@/hooks/use-element-width"
import { foldHeaderControls } from "@/lib/pane-header-fold"
import { tabRowReserve } from "@/lib/panel-tab-fit"
import { useStreamOrDraft, isDmDraftId, useActiveBotPresence, useEffectiveArchived } from "@/hooks"
import {
  useWorkspaceDmPeers,
  useWorkspaceMetadata,
  useWorkspaceStream,
  type CachedStream,
} from "@/stores/workspace-store"
import { useCurrentWorkspaceUserId } from "@/hooks/use-current-workspace-user-id"
import { useCoordinatedLoading, useCurrentPane, usePanel, useSidebar } from "@/contexts"
import { StreamLoadingIndicator } from "@/components/loading"
import { useUserProfile } from "@/components/user-profile"
import { useStreamSettings } from "@/components/stream-settings/use-stream-settings"
import { streamHasMembers, useStreamMembers } from "@/components/stream-settings/use-stream-members"
import { useExplorerUrlState } from "@/components/attachment-explorer"
import { useOutcomesUrlState } from "@/components/agent-outcomes"
import { StreamContent, TimelineSkeleton, AgentActivityHeaderChip } from "@/components/timeline"
import { JoinChannelBar } from "@/components/timeline/join-channel-bar"
import { StreamErrorBoundary } from "@/components/stream-error-boundary"
import { DocPaneBody } from "@/components/docs/doc-pane-body"
import { docExportActions } from "@/components/docs/doc-export-actions"
import { useDocCanWrite, useDocJoin } from "@/components/docs/use-doc-can-write"
import { DocMoveDialog } from "@/components/docs/doc-move-dialog"
import { useMoveDoc } from "@/components/docs/use-move-doc"
import { useDocSync } from "@/components/docs/use-doc-sync"
import { useDocDeepLinkLanding } from "@/components/docs/use-doc-deep-link-landing"
import { useLiveDocTitle } from "@/components/docs/use-live-doc-title"
import { DocPresenceAvatars } from "@/components/docs/doc-presence-avatars"
import { DocsHeaderChip, useHostedDocs } from "@/components/docs/docs-header-chip"
import { docListHref } from "@/components/docs/doc-list"
import { LabelPicker } from "@/components/labels/label-picker"
import { LabelStack } from "@/components/labels/label-stack"
import { StreamHeaderEncryptionAction } from "@/components/encryption/stream-encryption-affordance"
import { StreamEncryptionGate } from "@/components/encryption/stream-encryption-gate"
import { useDecryptedStreamName, useStreamNameDecrypting } from "@/hooks/use-decrypted-stream-name"
import { Skeleton } from "@/components/ui/skeleton"
import { CallStartMenu, RejoinBar, useCallStart } from "@/components/call"
import { ThreadHeader } from "@/components/thread"
import { StreamTitlePreview } from "@/components/layout"
import { useConversationOverlayParam } from "@/components/timeline/conversation-overlay/use-conversation-overlay"
import { AsideHeaderChip, useAsideHeaderAction } from "@/components/aside/aside-header-chip"
import { useInputMode } from "@/hooks/use-input-mode"
import { useIsMobile } from "@/hooks/use-mobile"
import { useCreateDoc } from "@/hooks/use-create-doc"
import { PANEL_PARAM, soleFirstPanelOf } from "@/lib/panel-tabs"
import { InviteActorButton, InviteBotButton } from "@/components/encryption"
import {
  LabelableResourceTypes,
  StreamTypes,
  streamTypeCapabilities,
  isTopLevelDoc as isTopLevelDocStream,
} from "@threahq/types"
import {
  STREAM_ICONS,
  findDmPeerUserId,
  getStreamTypeLabel,
  offersArchiveToggle,
  streamFallbackLabel,
  streamLabel,
} from "@/lib/streams"
import { StreamSheet } from "@/components/stream-sheet"
import { PaneHeader } from "./pane-header"
import { PaneLanded } from "./pane-host"
import { usePaneSplitActions } from "./panel-tab-menu"
import { SharedWithBadge } from "@/components/shared-with-badge"
import { useStreamContextToggle } from "@/components/stream-context"
import { copyStreamLink } from "@/lib/stream-links"
import { dispatchStartBatchSelect } from "@/lib/batch-selection-events"
import { streamViewOf, withStreamView } from "@/lib/board/stream-view"
import { StreamBoardView } from "@/components/board/stream-board-view"
import { StreamViewSwitch, useStreamViewMenuActions } from "@/components/board/stream-view-switch"

interface StreamPaneProps {
  workspaceId: string
  streamId: string
  highlightMessageId: string | null
  autoFocus: boolean
  offersContext?: boolean
  className?: string
}

const pickArchiveOwner = (row: CachedStream) => ({
  id: row.id,
  displayName: row.displayName,
  createdBy: row.createdBy,
  archivedAt: row.archivedAt,
})

export function StreamPane({
  workspaceId,
  streamId,
  highlightMessageId,
  autoFocus,
  offersContext = true,
  className,
}: StreamPaneProps) {
  const [searchParams, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  const {
    stream,
    isDraft,
    error,
    rename,
    canRename,
    renamePending,
    renameError,
    archive,
    unarchive,
    archivedAncestor,
  } = useStreamOrDraft(workspaceId, streamId)
  const { isMobile } = useSidebar()
  const isNarrow = useIsMobile()
  const [isContextOpen, toggleContext] = useStreamContextToggle(streamId)
  const routeStreamId = useParams<{ streamId: string }>().streamId
  const isPageStream = routeStreamId === streamId
  const { inFirstColumn, layout, hasTabs, section, tabbed } = usePanel()
  const isLoading = useCoordinatedLoading((loading) => !inFirstColumn && loading.getStreamState(streamId) === "loading")
  const headerRef = useRef<HTMLElement>(null)
  const headerWidth = useElementWidth(headerRef)
  const leadingRef = useRef<HTMLDivElement>(null)
  const leadingWidth = useElementWidth(leadingRef)
  const chipsRef = useRef<HTMLDivElement>(null)
  const chipsWidth = useElementWidth(chipsRef)
  const callStart = useCallStart(workspaceId, streamId)
  const trailingRef = useRef<HTMLDivElement>(null)
  const trailingWidth = useElementWidth(trailingRef)
  const {
    owned: ownsConversationOverlay,
    on: isConversationOverlayOn,
    setOn: setConversationOverlayOn,
  } = useConversationOverlayParam(streamId)
  const currentPane = useCurrentPane()
  const isCurrentPane = currentPane === null || currentPane === streamId
  const zone = inFirstColumn ? "main" : "panel"

  const splitActions = usePaneSplitActions()

  const { openUserProfile } = useUserProfile()
  const { openStreamSettings } = useStreamSettings()
  const { openStreamMembers } = useStreamMembers()
  const { open: openExplorer } = useExplorerUrlState()
  const { open: openOutcomes } = useOutcomesUrlState()
  const dmPeers = useWorkspaceDmPeers(workspaceId)
  const workspaceMetadata = useWorkspaceMetadata(workspaceId)
  const decryptedStreamName = useDecryptedStreamName(workspaceId, stream)
  const nameDecrypting = useStreamNameDecrypting(workspaceId, stream)
  useEffect(() => {
    if (renameError) toast.error(renameError.message)
  }, [renameError])
  const activeBotPresence = useActiveBotPresence(workspaceId, streamId, stream?.agentBotId)

  const isThread = stream?.type === StreamTypes.THREAD
  const isChannel = stream?.type === StreamTypes.CHANNEL
  const isDm = stream?.type === StreamTypes.DM
  const isDoc = stream?.type === StreamTypes.DOC
  const hasTimeline = !isDoc
  const isTopLevelDoc = stream ? isTopLevelDocStream(stream) : false
  const docTitle = useLiveDocTitle(workspaceId, isDoc ? streamId : undefined, "").title
  const canWriteDoc = useDocCanWrite(workspaceId, stream)
  const docSync = useDocSync(workspaceId, isDoc ? streamId : null)
  useDocDeepLinkLanding(isDoc ? streamId : null, highlightMessageId)
  const hostedDocs = useHostedDocs(
    workspaceId,
    stream && !isDraft && streamTypeCapabilities(stream.type).hostsDocs ? stream.id : null
  )
  const createDoc = useCreateDoc(workspaceId, isDraft ? undefined : stream)
  const currentUserId = useCurrentWorkspaceUserId(workspaceId)
  const { canJoin: offersDocJoin, landJoinedMembership } = useDocJoin(workspaceId, stream)
  const docRow = useWorkspaceStream(workspaceId, isDoc ? streamId : undefined, pickArchiveOwner)
  const docRoot = useWorkspaceStream(
    workspaceId,
    isDoc ? (stream?.rootStreamId ?? undefined) : undefined,
    pickArchiveOwner
  )
  const docArchived = useEffectiveArchived({
    workspaceId,
    stream: isDoc ? stream : undefined,
    fallbackArchived: archivedAncestor,
  })
  const { ancestorArchived } = docArchived
  const canChangeDocArchive = isDoc && offersArchiveToggle(currentUserId, docRow, docRoot, ancestorArchived)
  const docMove = useMoveDoc(
    workspaceId,
    isDoc && docRow ? { ...docRow, parentStreamId: stream?.parentStreamId } : undefined,
    canWriteDoc === true && !ancestorArchived
  )
  const offersBoardView = (isChannel || isDm) && !isDraft && hasTabs && offersContext
  const listedAsBoard = offersBoardView && streamViewOf(searchParams, streamId) === "board"
  const view = listedAsBoard && highlightMessageId === null ? "board" : "timeline"
  const isTimelineView = view === "timeline"
  useEffect(() => {
    if (!listedAsBoard || highlightMessageId === null) return
    setSearchParams((prev) => withStreamView(prev, streamId, "timeline"), { replace: true })
  }, [listedAsBoard, highlightMessageId, setSearchParams, streamId])
  const ownsDeepLink = highlightMessageId !== null
  const viewMenuActions = useStreamViewMenuActions(streamId, view, ownsDeepLink)
  const dmPeerUserId = isDm ? findDmPeerUserId(streamId, dmPeers) : null

  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState("")
  const isTouchInput = useInputMode() === "touch"
  const [pendingName, setPendingName] = useState<string | null>(null)
  const [isMenuDrawerOpen, setIsMenuDrawerOpen] = useState(false)
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [moveDocOpen, setMoveDocOpen] = useState(false)
  const [agentCardOpen, setAgentCardOpen] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const isScratchpad = stream?.type === StreamTypes.SCRATCHPAD
  const isEncryptedScratchpad = isScratchpad && !!stream?.e2eEnabled
  const isArchived = stream?.archivedAt != null
  const isDmDraft = isDraft && isDmDraftId(streamId)
  let streamName = "Stream"
  if (stream) {
    streamName = pendingName ?? decryptedStreamName ?? streamLabel(stream, isScratchpad ? "sidebar" : "generic")
  } else if (isDraft) {
    streamName = streamFallbackLabel(isDmDraft ? "dm" : "scratchpad", "sidebar")
  }

  const currentDisplayedName = decryptedStreamName ?? stream?.displayName ?? ""

  const canRenameScratchpad = canRename

  const handleStartRename = () => {
    if (!canRenameScratchpad) return
    setEditValue(currentDisplayedName)
    setIsEditing(true)
  }

  const handleSaveRename = async () => {
    const trimmed = editValue.trim()
    setIsEditing(false)

    if (!trimmed || trimmed === currentDisplayedName) return

    setPendingName(trimmed)
    try {
      await rename(trimmed)
    } catch (err) {
      console.error("Failed to rename stream", err)
    } finally {
      setPendingName(null)
    }
  }

  const handleArchive = async () => {
    try {
      await archive()
    } catch {
      toast.error("Failed to archive")
    }
  }

  const handleUnarchive = async () => {
    try {
      await unarchive?.()
    } catch {
      toast.error("Failed to unarchive")
    }
  }

  const handleSelectMessages = () => {
    dispatchStartBatchSelect(streamId, "moveToThread")
  }

  const isSystem = stream?.type === StreamTypes.SYSTEM
  const labelsAction: SidebarActionItem = {
    id: "labels",
    label: "Labels…",
    icon: Tag,
    onSelect: () => setLabelPickerOpen(true),
  }
  const copyLinkAction: SidebarActionItem = {
    id: "copy-link",
    label: "Copy link",
    icon: Link2,
    onSelect: () => void copyStreamLink(workspaceId, streamId),
  }
  const membersActions: SidebarActionItem[] = streamHasMembers(stream)
    ? [{ id: "members", label: "Members", icon: Users, onSelect: () => openStreamMembers(streamId) }]
    : []
  const offersSettings = !isDoc || isTopLevelDoc
  const settingsAction: SidebarActionItem = {
    id: "stream-settings",
    label: "Settings",
    icon: SlidersHorizontal,
    onSelect: () => openStreamSettings(streamId),
  }
  const streamMenuActions: SidebarActionItem[] = []
  if (isDoc) {
    streamMenuActions.push(copyLinkAction)
    if (docSync.phase === "ready") {
      streamMenuActions.push(...docExportActions(docSync.ydoc, docTitle))
    }
    const isWholePage = layout.columns.length === 1 && soleFirstPanelOf(layout) === streamId
    if (!isWholePage && !isMobile) {
      streamMenuActions.push({
        id: "open-full-page",
        label: "Open full page",
        icon: AppWindow,
        href: `/w/${workspaceId}/s/${streamId}?${PANEL_PARAM}=${streamId}`,
      })
    }
    if (offersSettings) streamMenuActions.push(settingsAction)
    streamMenuActions.push(...membersActions, labelsAction)
  } else {
    streamMenuActions.push(settingsAction, ...membersActions, labelsAction, copyLinkAction)
  }
  if (createDoc.enabled) {
    streamMenuActions.push({
      id: "new-doc",
      label: "New doc",
      icon: FilePlus,
      onSelect: () => void createDoc.run(),
    })
  }
  if (!isArchived && !isSystem && hasTimeline && isTimelineView) {
    streamMenuActions.push({
      id: "move-messages",
      label: "Move messages…",
      icon: CornerDownRight,
      onSelect: handleSelectMessages,
      separatorBefore: true,
    })
  }
  streamMenuActions.push({
    id: "browse-files",
    label: "Browse files…",
    icon: Paperclip,
    onSelect: () => openExplorer({ streamIds: [streamId] }),
  })
  if (hasTimeline) {
    streamMenuActions.push({
      id: "view-outcomes",
      label: "Agent agenda…",
      icon: ListChecks,
      onSelect: () => openOutcomes({ streamIds: [streamId] }),
    })
  }
  if (isScratchpad && canRenameScratchpad) {
    streamMenuActions.push({
      id: "rename",
      label: "Rename",
      icon: Pencil,
      onSelect: handleStartRename,
      separatorBefore: streamMenuActions.length > 0,
    })
  }
  if (docMove.enabled) {
    streamMenuActions.push({
      id: "move-doc",
      label: "Move to…",
      icon: CornerDownRight,
      onSelect: () => setMoveDocOpen(true),
      separatorBefore: true,
    })
  }
  const offersArchiveAction = isScratchpad || canChangeDocArchive
  if (offersArchiveAction) {
    streamMenuActions.push(
      isArchived
        ? {
            id: "unarchive",
            label: "Unarchive",
            icon: Archive,
            onSelect: handleUnarchive,
            separatorBefore: true,
          }
        : {
            id: "archive",
            label: "Archive",
            icon: Archive,
            onSelect: handleArchive,
            variant: "destructive",
            separatorBefore: true,
          }
    )
  }

  const sheetViewActions: SidebarActionItem[] = []
  if (isMobile) {
    if (isDm && dmPeerUserId) {
      sheetViewActions.push({
        id: "view-profile",
        label: "View profile",
        icon: UserRound,
        onSelect: () => openUserProfile(dmPeerUserId),
      })
    }
    if (!isDraft && hasTimeline && offersContext) {
      sheetViewActions.push({
        id: "stream-context",
        label: "In this stream",
        description: "Links, files & memories",
        icon: PanelRight,
        onSelect: toggleContext,
      })
    }
    if ((isChannel || isDm) && ownsConversationOverlay) {
      sheetViewActions.push({
        id: "conversation-overlay",
        label: "Conversations",
        description: isConversationOverlayOn ? "On — tap to turn off" : null,
        icon: Layers,
        onSelect: () => setConversationOverlayOn(!isConversationOverlayOn),
      })
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      handleSaveRename()
    } else if (e.key === "Escape") {
      setIsEditing(false)
    }
  }

  const companionModeIndicator =
    stream && isScratchpad && (!isMobile || isDraft || agentCardOpen) ? (
      <ScratchpadAgentPill
        workspaceId={workspaceId}
        streamId={streamId}
        stream={stream}
        isDraft={isDraft}
        configuredCategories={workspaceMetadata?.configuredToolCategories}
        open={agentCardOpen}
        onOpenChange={setAgentCardOpen}
      />
    ) : null

  const offersStreamActions = !isArchived || offersArchiveAction
  const canOpenSheet = !!stream && !isDraft && (offersStreamActions || sheetViewActions.length > 0)
  const ownMenuActions: SidebarActionItem[] = stream && !isDraft && offersStreamActions ? streamMenuActions : []
  const asideAction = useAsideHeaderAction(workspaceId, isDraft ? undefined : stream)
  const gap = 8
  const iconGap = 4
  const icon = 32 + iconGap
  const offersCall = !!stream && !isDraft && (isChannel || isDm)
  const offersAside = asideAction !== null
  const offersSearch = !isDraft && hasTimeline && isTimelineView
  const offersContextIcon = !!stream && !isDraft && hasTimeline && offersContext
  const offersOverlay = (isChannel || isDm) && ownsConversationOverlay
  const offersGear = !!stream && !isDraft && offersStreamActions && offersSettings
  const foldable = [
    ...(offersGear ? [{ id: "settings", width: icon }] : []),
    ...(offersAside ? [{ id: "aside-label", width: 60 }] : []),
    ...(offersBoardView ? [{ id: "view", width: 128 + iconGap }] : []),
    ...(offersOverlay ? [{ id: "overlay", width: icon }] : []),
    ...(offersContextIcon ? [{ id: "context", width: icon }] : []),
    ...(offersSearch ? [{ id: "search", width: icon }] : []),
    ...(offersAside ? [{ id: "aside", width: icon }] : []),
    ...(offersCall ? [{ id: "call", width: callStart.width + iconGap }] : []),
  ]
  const folded = isMobile
    ? new Set<string>()
    : foldHeaderControls(
        headerWidth,
        32 +
          (leadingWidth > 0 ? leadingWidth + gap : 0) +
          (tabbed ? -gap : gap) +
          (chipsWidth > 0 ? chipsWidth + gap : 0) +
          gap -
          iconGap +
          (trailingWidth > 0 ? trailingWidth + gap : 0),
        foldable,
        tabbed ? tabRowReserve(section?.ids.length ?? 0) : undefined
      )
  const searchInMenu = !isMobile && offersSearch && folded.has("search")
  const openSearch = () => {
    document.dispatchEvent(new CustomEvent("threa:open-stream-search", { detail: { streamId } }))
  }
  const offersSheet = isMobile && canOpenSheet
  const sheetHoldsControls = isNarrow && canOpenSheet
  const nameOpensSheet = offersSheet && !isEditing && !isThread && !isDoc
  const asideNeedsHeader = asideAction?.attention === "new" || asideAction?.attention === "working"
  const showsAside = !folded.has("aside") && (!sheetHoldsControls || asideNeedsHeader)
  const quickActions = [
    offersSearch && {
      id: "search",
      label: "Search",
      ariaLabel: "Search in conversation",
      icon: Search,
      onSelect: openSearch,
    },
    hostedDocs.length > 0 && {
      id: "docs",
      label: "Docs",
      ariaLabel: `Docs, ${hostedDocs.length}`,
      icon: STREAM_ICONS[StreamTypes.DOC],
      count: hostedDocs.length,
      onSelect: () => navigate(docListHref(workspaceId, new URLSearchParams(), { host: streamId })),
    },
    asideAction && {
      id: "aside",
      label: "Aside",
      ariaLabel: asideAction.label,
      icon: MessageSquareDashed,
      onSelect: asideAction.run,
    },
    offersGear && {
      id: "settings",
      label: "Settings",
      ariaLabel: "Stream settings",
      icon: SlidersHorizontal,
      onSelect: () => openStreamSettings(streamId),
    },
  ].filter((action) => !!action)
  const callInMenu = offersCall && folded.has("call")
  const callActions: SidebarActionItem[] = callStart.takeOver
    ? [
        {
          id: "call-take-over",
          label: "Take over call on this device",
          icon: PhoneForwarded,
          onSelect: callStart.takeOver,
        },
      ]
    : [
        { id: "call-voice", label: "Start voice call", icon: Phone, onSelect: () => callStart.start(false) },
        { id: "call-video", label: "Start video call", icon: Video, onSelect: () => callStart.start(true) },
      ]
  const foldedActions: SidebarActionItem[] = [
    ...(offersBoardView && folded.has("view") ? viewMenuActions : []),
    ...(callInMenu && !callStart.callActive ? callActions : []),
    ...(asideAction && folded.has("aside")
      ? [{ id: "aside", label: asideAction.label, icon: MessageSquareDashed, onSelect: asideAction.run }]
      : []),
    ...(searchInMenu ? [{ id: "search", label: "Search in conversation", icon: Search, onSelect: openSearch }] : []),
    ...(folded.has("context")
      ? [
          {
            id: "stream-context",
            label: "In this stream",
            description: isContextOpen ? "On" : "Links, files & memories",
            icon: PanelRight,
            onSelect: toggleContext,
          },
        ]
      : []),
    ...(folded.has("overlay")
      ? [
          {
            id: "conversation-overlay",
            label: "Conversations",
            description: isConversationOverlayOn ? "On" : null,
            icon: Layers,
            onSelect: () => setConversationOverlayOn(!isConversationOverlayOn),
          },
        ]
      : []),
  ]
  const desktopMenuActions = joinActionGroups([foldedActions, splitActions, ownMenuActions])
  const callInSheet = offersCall && sheetHoldsControls && !callStart.takeOver
  const sheetActions = joinActionGroups([
    sheetViewActions,
    callInSheet && !callStart.callActive ? callActions : [],
    (offersStreamActions ? streamMenuActions : []).filter(
      (action) => !sheetHoldsControls || action.id !== settingsAction.id
    ),
  ])

  const streamNameText = <EmojiText>{streamName}</EmojiText>
  let headerTitle: React.ReactNode
  if (isEditing) {
    headerTitle = (
      <Input
        ref={inputRef}
        value={editValue}
        onChange={(e) => setEditValue(e.target.value)}
        onBlur={handleSaveRename}
        onKeyDown={handleKeyDown}
        className="h-8 max-w-xs font-semibold"
        placeholder="Scratchpad name"
        autoFocus
        disabled={renamePending}
      />
    )
  } else if ((isThread || isDoc) && stream) {
    headerTitle = <ThreadHeader workspaceId={workspaceId} stream={stream} />
  } else if (isMobile && canOpenSheet) {
    const headerAgent = isScratchpad ? activeBotPresence : null
    const agentState = headerAgent ? `, ${agentConnectionLabel(headerAgent)}` : ""
    headerTitle = (
      <StreamTitlePreview name={streamName}>
        <button
          type="button"
          onClick={() => setIsMenuDrawerOpen(true)}
          aria-label={`${streamName}${agentState}${isArchived ? ", Archived" : ""}${view === "board" ? ", Board" : ""} — stream details and actions`}
          aria-haspopup="dialog"
          className="-ml-2 flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors active:bg-accent/50"
        >
          {nameDecrypting && !pendingName ? (
            <Skeleton className="h-5 w-40" />
          ) : (
            <h1 className="min-w-0 truncate font-semibold">{streamNameText}</h1>
          )}
          {isEncryptedScratchpad && <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        </button>
      </StreamTitlePreview>
    )
  } else if (isScratchpad) {
    headerTitle = (
      <StreamTitlePreview name={streamName}>
        <div
          className={cn(
            "group reveal-host inline-flex items-center gap-1 rounded-md px-2 py-1 -ml-2 transition-colors min-w-0",
            canRenameScratchpad
              ? "cursor-pointer hover:bg-accent/50 hover:outline hover:outline-1 hover:outline-border"
              : "cursor-default"
          )}
          onClick={canRenameScratchpad ? handleStartRename : undefined}
        >
          {nameDecrypting && !pendingName ? (
            <Skeleton className="h-5 w-40" />
          ) : (
            <h1 className="font-semibold truncate">
              {streamNameText}
              {isDraft && <span className="ml-2 text-xs font-normal text-muted-foreground">(draft)</span>}
            </h1>
          )}
          {canRenameScratchpad && <Pencil className="reveal-actions h-3.5 w-3.5 shrink-0" />}
        </div>
      </StreamTitlePreview>
    )
  } else if (isDm && dmPeerUserId) {
    headerTitle = (
      <StreamTitlePreview name={streamName}>
        <button
          type="button"
          onClick={() => openUserProfile(dmPeerUserId)}
          className="font-semibold truncate hover:underline text-left"
        >
          {streamNameText}
        </button>
      </StreamTitlePreview>
    )
  } else {
    headerTitle = (
      <StreamTitlePreview name={streamName}>
        <h1 className="font-semibold truncate">{streamNameText}</h1>
      </StreamTitlePreview>
    )
  }

  const chips = (
    <div ref={chipsRef} className={cn("flex shrink-0 items-center empty:hidden", isMobile ? "gap-1" : "gap-2")}>
      <AgentActivityHeaderChip workspaceId={workspaceId} streamId={streamId} compact={isMobile || tabbed} />
      {docSync.phase === "ready" && <DocPresenceAvatars workspaceId={workspaceId} presence={docSync.presence} />}
      {hostedDocs.length > 0 && !sheetHoldsControls && (
        <DocsHeaderChip workspaceId={workspaceId} hostId={streamId} docs={hostedDocs} />
      )}
    </div>
  )

  let body: React.ReactNode
  if (isDoc && stream) {
    body = (
      <DocPaneBody
        workspaceId={workspaceId}
        docId={streamId}
        canWrite={canWriteDoc}
        view={docSync}
        archived={docArchived}
        onUnarchive={canChangeDocArchive && isArchived ? handleUnarchive : undefined}
      />
    )
  } else if (view === "board") {
    body = (
      <StreamBoardView
        workspaceId={workspaceId}
        streamId={streamId}
        autoFocus={autoFocus && isCurrentPane && isPageStream}
      />
    )
  } else {
    body = (
      <StreamContent
        workspaceId={workspaceId}
        streamId={streamId}
        highlightMessageId={highlightMessageId}
        isDraft={isDraft}
        autoFocus={autoFocus && isCurrentPane && (isPageStream || isThread)}
      />
    )
  }

  return (
    <div className={cn("flex h-full flex-col", className)} data-editor-zone={inFirstColumn ? undefined : "panel"}>
      <PaneHeader
        workspaceId={workspaceId}
        name={streamName}
        editingTitle={isEditing}
        className={cn(isTouchInput && !isEditing && "select-none")}
        measureRefs={{ header: headerRef, leading: leadingRef, trailing: trailingRef }}
        canFoldControls={!isMobile && folded.size < foldable.length}
        splitsInPaneMenu
        tabLabels={
          <LabelStack workspaceId={workspaceId} resourceType={LabelableResourceTypes.STREAM} resourceId={streamId} />
        }
        title={
          <>
            {isArchived && !isEditing ? (
              <div className="contents text-muted-foreground">
                <span role="img" aria-label="Archived" title="Archived" className="shrink-0">
                  <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                {headerTitle}
              </div>
            ) : (
              headerTitle
            )}
            {!isMobile && chips}
            {(!isMobile || !canOpenSheet) && !tabbed && (
              <div className="-mx-2 -my-1.5 flex min-w-0 items-center gap-2 overflow-x-auto px-2 py-1.5 scrollbar-none">
                {stream && !isDraft && (
                  <LabelStack
                    workspaceId={workspaceId}
                    resourceType={LabelableResourceTypes.STREAM}
                    resourceId={streamId}
                    className="shrink-0"
                  />
                )}
                {isEncryptedScratchpad && !isDraft && (
                  <StreamHeaderEncryptionAction workspaceId={workspaceId} encrypted streamId={streamId} />
                )}
                {stream && isScratchpad && !isDraft && (
                  <>
                    <InviteActorButton workspaceId={workspaceId} stream={stream} kind="enclave" />
                    <InviteBotButton workspaceId={workspaceId} stream={stream} />
                  </>
                )}
                {stream && (isChannel || isThread) && !isDraft && (
                  <SharedWithBadge workspaceId={workspaceId} stream={stream} className="shrink-0" />
                )}
              </div>
            )}
          </>
        }
        subtitle={
          <>
            {companionModeIndicator}
            {stream && !isThread && !isScratchpad && !isChannel && !isDraft && (
              <span className="truncate text-xs text-muted-foreground">{getStreamTypeLabel(stream.type)}</span>
            )}
          </>
        }
        menu={
          <>
            {stream && offersSheet && (
              <>
                {!nameOpensSheet && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    aria-label="Stream actions"
                    onClick={() => setIsMenuDrawerOpen(true)}
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                )}
                <StreamSheet
                  open={isMenuDrawerOpen}
                  onOpenChange={setIsMenuDrawerOpen}
                  workspaceId={workspaceId}
                  streamId={streamId}
                  stream={stream}
                  streamName={streamName}
                  viewSwitch={
                    offersBoardView ? (
                      <StreamViewSwitch
                        streamId={streamId}
                        view={view}
                        ownsDeepLink={ownsDeepLink}
                        inSheet
                        onCloseSheet={() => setIsMenuDrawerOpen(false)}
                      />
                    ) : undefined
                  }
                  quickActions={sheetHoldsControls ? quickActions : []}
                  actions={sheetActions}
                />
              </>
            )}
            {!isMobile && desktopMenuActions.length > 0 && (
              <SidebarActionMenu
                actions={desktopMenuActions}
                ariaLabel="Stream actions"
                contentClassName="w-auto min-w-40 max-w-64"
                trigger={
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Stream actions">
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                }
              />
            )}
          </>
        }
      >
        <StreamLoadingIndicator isLoading={isLoading} />
        {tabbed && !isMobile && chips}
        <div className="flex items-center gap-1 empty:hidden">
          {isMobile && chips}
          {offersBoardView && !isMobile && !folded.has("view") && (
            <StreamViewSwitch streamId={streamId} view={view} ownsDeepLink={ownsDeepLink} />
          )}
          {offersCall && !callInMenu && !callInSheet && (
            <CallStartMenu workspaceId={workspaceId} streamId={streamId} startLabel="Start a call" />
          )}
          {asideAction && showsAside && (
            <AsideHeaderChip action={asideAction} compact={isMobile || folded.has("aside-label")} />
          )}
          {offersSearch && !searchInMenu && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="Search in conversation"
              aria-label="Search in conversation"
              onClick={openSearch}
            >
              <Search className="h-4 w-4" />
            </Button>
          )}
          {offersContextIcon && !isMobile && !folded.has("context") && (
            <Button
              variant="ghost"
              size="icon"
              className={cn("h-8 w-8", isContextOpen && "bg-accent text-accent-foreground")}
              title="In this stream — links, files & memories"
              aria-label="In this stream"
              aria-pressed={isContextOpen}
              onClick={toggleContext}
            >
              <PanelRight className="h-4 w-4" />
            </Button>
          )}
          {offersOverlay && !isMobile && !folded.has("overlay") && (
            <Button
              variant="ghost"
              size="icon"
              className={cn("h-8 w-8", isConversationOverlayOn && "bg-accent text-accent-foreground")}
              title="Conversations"
              aria-label="Conversations"
              aria-pressed={isConversationOverlayOn}
              onClick={() => setConversationOverlayOn(!isConversationOverlayOn)}
            >
              <Layers className="h-4 w-4" />
            </Button>
          )}
          {offersGear && !folded.has("settings") && !sheetHoldsControls && (
            <Button
              variant="ghost"
              size="icon"
              className="relative h-8 w-8 [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-1.5 [@media(pointer:coarse)]:after:content-['']"
              title="Stream settings"
              aria-label="Stream settings"
              onClick={() => openStreamSettings(streamId, "general")}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
            </Button>
          )}
        </div>
      </PaneHeader>
      {(isChannel || isDm) && !isDraft && <RejoinBar workspaceId={workspaceId} streamId={streamId} />}
      {offersDocJoin && (
        <JoinChannelBar
          workspaceId={workspaceId}
          streamId={streamId}
          streamName={docTitle || streamName}
          streamType={StreamTypes.DOC}
          onJoined={(membership) => void landJoinedMembership(membership)}
        />
      )}
      <div
        className="relative isolate flex-1 overflow-hidden"
        role={isPageStream ? "main" : undefined}
        data-editor-zone={zone}
      >
        <StreamErrorBoundary streamId={streamId} queryError={error}>
          <StreamEncryptionGate workspaceId={workspaceId} encrypted={isEncryptedScratchpad && !isDraft}>
            <PaneLanded fallback={<TimelineSkeleton />}>{body}</PaneLanded>
          </StreamEncryptionGate>
        </StreamErrorBoundary>
      </div>
      {docMove.enabled && (
        <DocMoveDialog
          workspaceId={workspaceId}
          docTitle={docTitle || streamName}
          open={moveDocOpen}
          onOpenChange={setMoveDocOpen}
          docMove={docMove}
        />
      )}
      {stream && !isDraft && (
        <LabelPicker
          workspaceId={workspaceId}
          resourceType={LabelableResourceTypes.STREAM}
          resourceId={streamId}
          open={labelPickerOpen}
          onOpenChange={setLabelPickerOpen}
        />
      )}
    </div>
  )
}

function joinActionGroups(groups: SidebarActionItem[][]): SidebarActionItem[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, groupIndex) =>
      group.map((action, i) => (i === 0 && groupIndex > 0 ? { ...action, separatorBefore: true } : action))
    )
}
