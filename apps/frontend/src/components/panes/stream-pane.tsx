import { useState, useRef, useEffect } from "react"
import { toast } from "sonner"
import { useParams, useSearchParams } from "react-router-dom"
import {
  AppWindow,
  ListChecks,
  MoreHorizontal,
  Pencil,
  Archive,
  MessageCircle,
  ArchiveX,
  Search,
  Phone,
  PhoneForwarded,
  Video,
  CornerDownRight,
  Paperclip,
  SlidersHorizontal,
  Sparkles,
  Moon,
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
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { DraftAgentSettings } from "@/components/stream-settings/draft-agent-settings"
import { LiveAgentSettings } from "@/components/stream-settings/live-agent-settings"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { EmojiText } from "@/components/workspace-emoji"
import { Badge } from "@/components/ui/badge"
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
import { createConversationsPanelId, useCoordinatedLoading, useCurrentPane, usePanel, useSidebar } from "@/contexts"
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
import { LabelPicker } from "@/components/labels/label-picker"
import { LabelStack } from "@/components/labels/label-stack"
import { StreamHeaderEncryptionAction } from "@/components/encryption/stream-encryption-affordance"
import { StreamEncryptionGate } from "@/components/encryption/stream-encryption-gate"
import { useDecryptedStreamName, useStreamNameDecrypting } from "@/hooks/use-decrypted-stream-name"
import { Skeleton } from "@/components/ui/skeleton"
import { CallStartMenu, RejoinBar, useCallStart } from "@/components/call"
import { ThreadHeader } from "@/components/thread"
import { StreamTitlePreview } from "@/components/layout"
import { AsideHeaderChip, useAsideHeaderAction } from "@/components/aside/aside-header-chip"
import { useInputMode } from "@/hooks/use-input-mode"
import { useCreateDoc } from "@/hooks/use-create-doc"
import { useCoverClose } from "@/hooks/use-cover-close"
import { CONVERSATION_OVERLAY_COVER } from "@/lib/covers"
import { PANEL_PARAM, panelIdsOf, primaryPanelOf, soleFirstPanelOf } from "@/lib/panel-tabs"
import { InviteActorButton, InviteBotButton } from "@/components/encryption"
import {
  BotRuntimeStatuses,
  CompanionModes,
  LabelableResourceTypes,
  StreamTypes,
  streamTypeCapabilities,
  isTopLevelDoc as isTopLevelDocStream,
} from "@threahq/types"
import {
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
import { usePaneToggle, useStreamContextToggle } from "@/components/stream-context"
import { copyStreamLink } from "@/lib/stream-links"
import { dispatchStartBatchSelect } from "@/lib/batch-selection-events"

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
  const ownsConversationOverlay = routeStreamId !== undefined && primaryPanelOf(layout) === streamId
  const currentPane = useCurrentPane()
  const isCurrentPane = currentPane === null || currentPane === streamId
  const zone = inFirstColumn ? "main" : "panel"

  const listId = createConversationsPanelId(streamId)
  const [, toggleConversationsList] = usePaneToggle(panelIdsOf(layout).includes(listId) ? listId : null, listId)
  const splitActions = usePaneSplitActions()

  const isConversationOverlayOn = searchParams.get("convOverlay") === "on"

  const closeConversationOverlay = useCoverClose(CONVERSATION_OVERLAY_COVER)
  const setConversationOverlayOn = (on: boolean) => {
    if (!on) {
      closeConversationOverlay()
      return
    }
    setSearchParams((prev) => {
      const newParams = new URLSearchParams(prev)
      newParams.set("convOverlay", "on")
      return newParams
    })
  }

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
  const activeBotPresence = useActiveBotPresence(workspaceId, streamId)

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
  const offersList = (isChannel || isDm) && hasTabs && offersContext
  const dmPeerUserId = isDm ? findDmPeerUserId(streamId, dmPeers) : null

  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState("")
  const isTouchInput = useInputMode() === "touch"
  const [pendingName, setPendingName] = useState<string | null>(null)
  const [isMenuDrawerOpen, setIsMenuDrawerOpen] = useState(false)
  const [labelPickerOpen, setLabelPickerOpen] = useState(false)
  const [moveDocOpen, setMoveDocOpen] = useState(false)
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
  if (!isArchived && !isSystem && hasTimeline) {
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
        label: "Conversation overlay",
        description: isConversationOverlayOn ? "On — tap to turn off" : null,
        icon: Layers,
        onSelect: () => setConversationOverlayOn(!isConversationOverlayOn),
      })
    }
    if (offersList) {
      sheetViewActions.push({
        id: "conversations-list",
        label: "Conversations list",
        icon: MessageCircle,
        onSelect: toggleConversationsList,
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

  const externalConnected =
    activeBotPresence?.presence?.status === BotRuntimeStatuses.AVAILABLE ||
    activeBotPresence?.presence?.status === BotRuntimeStatuses.BUSY

  let companionModeIndicator: React.ReactNode = null
  if (stream && isScratchpad && (!isMobile || isDraft)) {
    const isEncrypted = !!stream.e2eEnabled
    const isExternal = !isEncrypted && !!activeBotPresence
    const isOn = !isEncrypted && !isExternal && stream.companionMode === CompanionModes.ON

    let leadingVisual: React.ReactNode
    let modeLabel: string
    let pillVariant: string
    let hoverVariant: string
    let interactiveAria: string
    let iconOnly = false

    if (isEncrypted) {
      leadingVisual = <Lock className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
      modeLabel = "Encrypted"
      pillVariant = "border-border bg-secondary text-foreground"
      hoverVariant = "hover:bg-accent"
      interactiveAria = "End-to-end encrypted. Companion and tool settings."
      iconOnly = true
    } else if (isExternal) {
      leadingVisual = (
        <span
          className={cn(
            "inline-block size-2 shrink-0 rounded-full",
            externalConnected ? "bg-emerald-500" : "bg-muted-foreground/40"
          )}
          aria-hidden="true"
        />
      )
      modeLabel = "External"
      pillVariant = "border-border bg-secondary text-foreground"
      hoverVariant = "hover:bg-accent"
      interactiveAria = externalConnected
        ? "External agent connected. Click to change companion mode and tool access."
        : "External agent attached, not connected. Click to change companion mode and tool access."
    } else if (isOn) {
      leadingVisual = <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
      modeLabel = "Companion"
      pillVariant = "border-primary/30 bg-primary/5 text-foreground"
      hoverVariant = "hover:bg-primary/10"
      interactiveAria = "Companion is on. Click to change companion mode and tool access."
    } else {
      leadingVisual = <Moon className="h-3 w-3" aria-hidden="true" />
      modeLabel = "Quiet"
      pillVariant = "border-border bg-secondary text-muted-foreground"
      hoverVariant = "hover:bg-accent hover:text-foreground"
      interactiveAria = "Quiet mode. Click to change companion mode and tool access."
    }

    const pillBase = cn(
      "inline-flex items-center gap-1 rounded-full border py-0.5 text-xs font-semibold",
      iconOnly ? "px-1.5" : "px-2.5"
    )

    companionModeIndicator = (
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={interactiveAria}
            className={cn(
              pillBase,
              pillVariant,
              "cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              hoverVariant
            )}
          >
            {leadingVisual}
            {!iconOnly && (
              <>
                <span>{modeLabel}</span>
                <ChevronDown className="h-3 w-3 -mr-0.5 opacity-60" aria-hidden="true" />
              </>
            )}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-80">
          {isDraft ? (
            <DraftAgentSettings
              workspaceId={workspaceId}
              draftId={streamId}
              companionMode={stream.companionMode}
              allowedToolCategories={stream.allowedToolCategories ?? null}
              configuredCategories={workspaceMetadata?.configuredToolCategories}
            />
          ) : (
            <LiveAgentSettings
              workspaceId={workspaceId}
              streamId={streamId}
              companionMode={stream.companionMode}
              e2e={isEncrypted}
            />
          )}
        </PopoverContent>
      </Popover>
    )
  }

  const offersStreamActions = !isArchived || offersArchiveAction
  const canOpenSheet = !!stream && !isDraft && (offersStreamActions || sheetViewActions.length > 0)
  const listInMenu = offersList && !ownsConversationOverlay
  const ownMenuActions: SidebarActionItem[] =
    stream && !isDraft && offersStreamActions
      ? [
          ...(listInMenu
            ? [
                {
                  id: "conversations-list",
                  label: "Conversations list",
                  icon: MessageCircle,
                  onSelect: toggleConversationsList,
                },
              ]
            : []),
          ...streamMenuActions.map((action, i) =>
            i === 0 && listInMenu ? { ...action, separatorBefore: true } : action
          ),
        ]
      : []
  const asideAction = useAsideHeaderAction(workspaceId, isDraft ? undefined : stream)
  const gap = 8
  const iconGap = 4
  const icon = 32 + iconGap
  const offersCall = !!stream && !isDraft && (isChannel || isDm)
  const offersAside = asideAction !== null
  const offersSearch = !isDraft && hasTimeline
  const offersContextIcon = !!stream && !isDraft && hasTimeline && offersContext
  const offersOverlay = (isChannel || isDm) && ownsConversationOverlay
  const offersGear = !!stream && !isDraft && offersStreamActions && offersSettings
  const foldable = [
    ...(offersGear ? [{ id: "settings", width: icon }] : []),
    ...(offersAside ? [{ id: "aside-label", width: 60 }] : []),
    ...(offersOverlay ? [{ id: "overlay", width: 52 + iconGap }] : []),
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
            label: "Conversation overlay",
            description: isConversationOverlayOn ? "On" : null,
            icon: Layers,
            groupId: "conversation-views",
            onSelect: () => setConversationOverlayOn(!isConversationOverlayOn),
          },
          {
            id: "conversations-list",
            label: "Conversations list",
            icon: MessageCircle,
            groupId: "conversation-views",
            onSelect: toggleConversationsList,
          },
        ]
      : []),
  ]
  const desktopMenuActions = [foldedActions, splitActions, ownMenuActions]
    .filter((group) => group.length > 0)
    .flatMap((group, groupIndex) =>
      group.map((action, i) => (i === 0 && groupIndex > 0 ? { ...action, separatorBefore: true } : action))
    )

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
    headerTitle = (
      <>
        <ThreadHeader workspaceId={workspaceId} stream={stream} />
        {isMobile && canOpenSheet && isArchived && (
          <ArchiveX className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Archived" role="img" />
        )}
      </>
    )
  } else if (isMobile && canOpenSheet) {
    headerTitle = (
      <StreamTitlePreview name={streamName}>
        <button
          type="button"
          onClick={() => setIsMenuDrawerOpen(true)}
          aria-label={`${streamName} — stream details and actions`}
          aria-haspopup="dialog"
          className="-ml-2 flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors active:bg-accent/50"
        >
          {nameDecrypting && !pendingName ? (
            <Skeleton className="h-5 w-40" />
          ) : (
            <h1 className="min-w-0 truncate font-semibold">{streamNameText}</h1>
          )}
          {isEncryptedScratchpad && <Lock className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          {isScratchpad && !isEncryptedScratchpad && !!activeBotPresence && (
            <span
              className={cn(
                "inline-block size-2 shrink-0 rounded-full",
                externalConnected ? "bg-emerald-500" : "bg-muted-foreground/40"
              )}
              aria-hidden="true"
            />
          )}
          {isArchived && <ArchiveX className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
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
    <div ref={chipsRef} className="flex shrink-0 items-center gap-2 empty:hidden">
      {!tabbed && companionModeIndicator}
      <AgentActivityHeaderChip workspaceId={workspaceId} streamId={streamId} compact={isMobile || tabbed} />
      {docSync.phase === "ready" && <DocPresenceAvatars workspaceId={workspaceId} presence={docSync.presence} />}
      {hostedDocs.length > 0 && <DocsHeaderChip workspaceId={workspaceId} hostId={streamId} docs={hostedDocs} />}
    </div>
  )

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
            {headerTitle}
            {chips}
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
                {stream && !isThread && !isScratchpad && !isChannel && !isDraft && (
                  <Badge variant="secondary" className="shrink-0">
                    {getStreamTypeLabel(stream.type)}
                  </Badge>
                )}
                {stream && (isChannel || isThread) && !isDraft && (
                  <SharedWithBadge workspaceId={workspaceId} stream={stream} className="shrink-0" />
                )}
                {isArchived && (
                  <Badge variant="secondary" className="gap-1 shrink-0">
                    <ArchiveX className="h-3 w-3" />
                    Archived
                  </Badge>
                )}
              </div>
            )}
          </>
        }
        menu={
          <>
            {stream && isMobile && canOpenSheet && (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8"
                  aria-label="Stream actions"
                  onClick={() => setIsMenuDrawerOpen(true)}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
                <StreamSheet
                  open={isMenuDrawerOpen}
                  onOpenChange={setIsMenuDrawerOpen}
                  workspaceId={workspaceId}
                  streamId={streamId}
                  stream={stream}
                  streamName={streamName}
                  actions={[
                    ...sheetViewActions,
                    ...(offersStreamActions ? streamMenuActions : []).map((action, i) =>
                      i === 0 && sheetViewActions.length > 0 ? { ...action, separatorBefore: true } : action
                    ),
                  ]}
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
        {tabbed && chips}
        <div className="flex items-center gap-1 empty:hidden">
          {offersCall && !callInMenu && (
            <CallStartMenu workspaceId={workspaceId} streamId={streamId} startLabel="Start a call" />
          )}
          {asideAction && !folded.has("aside") && (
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
            <div className="flex items-stretch">
              <Button
                variant="ghost"
                size="icon"
                className={cn("h-8 w-8 rounded-r-none", isConversationOverlayOn && "bg-accent text-accent-foreground")}
                title="Conversation overlay"
                aria-label="Conversation overlay"
                aria-pressed={isConversationOverlayOn}
                onClick={() => setConversationOverlayOn(!isConversationOverlayOn)}
              >
                <Layers className="h-4 w-4" />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-7 rounded-l-none border-l border-border/50 px-0 sm:w-5"
                    aria-label="Other conversation views"
                  >
                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[200px]">
                  <DropdownMenuItem
                    className="gap-2 cursor-pointer font-medium"
                    onSelect={() => setConversationOverlayOn(!isConversationOverlayOn)}
                  >
                    <Layers className="h-4 w-4 text-muted-foreground" />
                    Conversation overlay
                  </DropdownMenuItem>
                  <DropdownMenuItem className="gap-2 cursor-pointer" onSelect={toggleConversationsList}>
                    <MessageCircle className="h-4 w-4 text-muted-foreground" />
                    Conversations list
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          {offersGear && !folded.has("settings") && (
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
            <PaneLanded fallback={<TimelineSkeleton />}>
              {isDoc && stream ? (
                <DocPaneBody
                  workspaceId={workspaceId}
                  docId={streamId}
                  canWrite={canWriteDoc}
                  view={docSync}
                  archived={docArchived}
                  onUnarchive={canChangeDocArchive && isArchived ? handleUnarchive : undefined}
                />
              ) : (
                <StreamContent
                  workspaceId={workspaceId}
                  streamId={streamId}
                  highlightMessageId={highlightMessageId}
                  isDraft={isDraft}
                  autoFocus={autoFocus && isCurrentPane && (isPageStream || isThread)}
                />
              )}
            </PaneLanded>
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
