import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Lock, RefreshCw, QuickNoteIcon, ScratchpadIcon } from "@/components/icons"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import { replaceEqualDeep } from "@tanstack/react-query"
import { useAuth } from "@/auth"
import { useCreateEncryptedScratchpad } from "@/hooks/use-create-encrypted-scratchpad"
import { useCreateTopLevelDoc } from "@/hooks/use-create-doc"
import { useE2eUnlockOptional } from "@/components/encryption/e2e-unlock-provider"
import { getE2eSessionState } from "@/stores/e2e-session-store"
import { useSealedNamePendingResolver } from "@/hooks/use-decrypted-stream-name"
import {
  useActivityCounts,
  useDraftSummary,
  useDraftScratchpads,
  useLiveSavedCount,
  useLiveScheduledCount,
  useSidebarConfig,
  useUnreadCounts,
  useAssignLabel,
  useUnassignLabel,
} from "@/hooks"
import { useSyncStatus } from "@/sync/sync-status"
import { useSyncEngine } from "@/sync/sync-engine"
import { deriveUnreadReactions } from "@/sync/unread-counters"
import {
  indexStreams,
  isPickableUser,
  useWorkspaceUsers,
  useWorkspaceStreams,
  useWorkspaceStreamMemberships,
  useWorkspaceDmPeers,
  useWorkspaceFromStore,
  useWorkspaceUnreadState,
  useWorkspaceLabels,
  useWorkspaceLabelAssignments,
  useWorkspaceMetadata,
  type CachedUnreadState,
} from "@/stores/workspace-store"
import {
  useCoordinatedLoading,
  useCurrentPane,
  useSidebar,
  usePreferencesOptional,
  usePanel,
  parseAsidePanel,
} from "@/contexts"
import { useCreateChannel } from "@/components/create-channel"
import { Button } from "@/components/ui/button"
import { SidebarShell } from "./sidebar-shell"
import { SidebarSearchPanel, useSearchPanel } from "@/components/search"
import { SidebarHeader } from "./sidebar-header"
import { SidebarQuickLinks } from "./quick-links"
import { SidebarStreamList } from "./sidebar-stream-list"
import { streamOfPane } from "./stream-pick"
import { HeaderSkeleton, QuickLinksSkeleton, StreamListSkeleton } from "./skeletons"
import { SidebarFooter } from "./sidebar-footer"
import { GettingStarted, hasWrittenFirstNote, useGettingStarted } from "./getting-started"
import { SidebarEditorDialog } from "./sidebar-editor"
import { resolveSections } from "./resolve-sections"
import { shareSections } from "./stable-rows"
import { shareById, useShared } from "@/lib/structural-sharing"
import { setStreamCustomSection, setSectionFilter, setSectionOrder, setSectionReverse } from "./sidebar-config"
import type { SectionViewChange } from "./section-view-options"
import { RemoveLabelDialog } from "./remove-label-dialog"
import type { SidebarActionItem } from "./sidebar-actions"
import {
  buildVirtualDmDrafts,
  calculateUrgency,
  categorizeStream,
  isSidebarStreamVisible,
  isUnreadStream,
  sidebarTreeRootId,
} from "./utils"
import type { StreamItemData } from "./types"
import {
  collectSealedStreamIds,
  sidebarHiddenStreamIds,
  isUtilityStream,
  resolveDmDisplayName,
  streamLabel,
} from "@/lib/streams"
import type { CachedLabel } from "@/hooks"
import { useUnreadStreamCount } from "@/components/board/use-unread-stream-count"
import { useLastBoardHref } from "@/hooks/use-last-location"
import { isClearInboxShortcutEvent, resolveClearInboxTargetStreamId } from "./inbox-clear-shortcut"
import { useStreamWarmup } from "@/hooks/use-stream-warmup"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { useAgentActiveStreamIds } from "@/stores/agent-activity-store"
import { useAsideState } from "@/stores/aside-store"
import { holdSidebarThreads, useHeldSidebarThreads } from "@/stores/sidebar-held-threads-store"
import { StreamTypes, LabelableResourceTypes } from "@threahq/types"
import { CLEAR_INBOX_STREAM_ACTION_ID, formatKeyBinding, getEffectiveKeyBinding } from "@/lib/keyboard-shortcuts"
import { useCanManageChannels } from "@/lib/use-can-manage-channels"
import { useGuestDmOpen } from "@/lib/use-guest-dm-open"

const EMPTY_UNREAD_IDS: ReadonlySet<string> = new Set()
const EMPTY_INBOX_ARRIVED_AT: Record<string, string> = {}
const EMPTY_COUNTS: Record<string, number> = {}

const pickSidebarUnreadState = (state: CachedUnreadState) => ({
  unreadCounts: state.unreadCounts,
  mentionCounts: state.mentionCounts,
  activityCounts: state.activityCounts,
  mutedStreamIds: state.mutedStreamIds,
  inboxHeldStreamIds: state.inboxHeldStreamIds,
  inboxArrivedAt: state.inboxArrivedAt,
  unreadReactions: deriveUnreadReactions(state.unreadActivities ?? []),
})

interface SidebarProps {
  workspaceId: string
}

export function Sidebar({ workspaceId }: SidebarProps) {
  const { draftCount, isLoading, loadedDraftStreamIdSignature } = useDraftSummary(workspaceId)
  return (
    <SidebarBody
      workspaceId={workspaceId}
      draftCount={isLoading ? 0 : draftCount}
      loadedDraftStreamIdSignature={loadedDraftStreamIdSignature}
    />
  )
}

interface SidebarBodyProps extends SidebarProps {
  draftCount: number
  loadedDraftStreamIdSignature: string
}

const SidebarBody = memo(function SidebarBody({
  workspaceId,
  draftCount,
  loadedDraftStreamIdSignature,
}: SidebarBodyProps) {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const { getSectionState, toggleSectionState, collapseOnMobile, isMobile } = useSidebar()
  const { isOpen: isSearchOpen } = useSearchPanel()
  const { config: sidebarConfig, setConfig: setSidebarConfig } = useSidebarConfig(workspaceId)
  const [isEditorOpen, setIsEditorOpen] = useState(false)
  const openLayoutEditor = useCallback(() => setIsEditorOpen(true), [])
  const { streamId: routeStreamId, "*": splat } = useParams<{ streamId: string; "*": string }>()
  const { panelId, hasTabs } = usePanel()
  const currentPane = useCurrentPane()
  const openAsideId = useAsideState()?.asideId
  const onAside = currentPane !== null && parseAsidePanel(currentPane) !== null
  const paneStreamId = hasTabs && currentPane !== null ? (streamOfPane(currentPane) ?? undefined) : routeStreamId
  const activeStreamId = onAside && openAsideId ? openAsideId : paneStreamId
  const agentActiveStreamIds = useAgentActiveStreamIds(workspaceId)
  const keptThreadIds = useMemo(() => {
    const ids = new Set(agentActiveStreamIds)
    if (routeStreamId) ids.add(routeStreamId)
    if (activeStreamId) ids.add(activeStreamId)
    if (panelId) ids.add(panelId)
    if (openAsideId) ids.add(openAsideId)
    return ids
  }, [agentActiveStreamIds, routeStreamId, activeStreamId, panelId, openAsideId])
  const heldThreadIds = useHeldSidebarThreads(workspaceId)
  const location = useLocation()
  const syncStatus = useSyncStatus(`workspace:${workspaceId}`)
  const syncEngine = useSyncEngine()
  const error = syncStatus === "error"
  const workspace = useWorkspaceFromStore(workspaceId)
  const unreadState = useWorkspaceUnreadState(workspaceId, pickSidebarUnreadState)
  const workspaceUsers = useWorkspaceUsers(workspaceId)
  const onboardingStreamId = useWorkspaceMetadata(workspaceId)?.onboardingStreamId ?? null
  const allIdbStreams = useWorkspaceStreams(workspaceId)
  const idbStreams = useMemo(() => allIdbStreams.filter((s) => !isUtilityStream(s)), [allIdbStreams])
  const idbStreamMemberships = useWorkspaceStreamMemberships(workspaceId)
  const idbDmPeers = useWorkspaceDmPeers(workspaceId)
  const labels = useWorkspaceLabels(workspaceId)
  const labelAssignments = useWorkspaceLabelAssignments(workspaceId)
  const { createScratchpad } = useDraftScratchpads(workspaceId)
  const { getUnreadCount, isInInbox, clearInbox } = useUnreadCounts(workspaceId)
  const { getMentionCount, getActivityCount, unreadActivityCount } = useActivityCounts(workspaceId)
  const { openCreateChannel } = useCreateChannel()
  const canManageChannels = useCanManageChannels(workspaceId)
  const { enabled: canCreateTopLevelDoc, run: createTopLevelDoc } = useCreateTopLevelDoc(workspaceId)
  const guestDmOpen = useGuestDmOpen(workspaceId)
  const { user } = useAuth()
  const assignLabel = useAssignLabel(workspaceId)
  const unassignLabel = useUnassignLabel(workspaceId)
  const preferencesContext = usePreferencesOptional()
  const [labelRemovePrompt, setLabelRemovePrompt] = useState<{ streamId: string; labelId: string } | null>(null)
  const navigate = useNavigate()
  const currentUser = workspaceUsers.find((u) => u.workosUserId === user?.id) ?? null
  const createEncryptedScratchpad = useCreateEncryptedScratchpad(workspaceId, currentUser?.id ?? null)
  const e2eUnlock = useE2eUnlockOptional()
  const isSealedNamePending = useSealedNamePendingResolver(workspaceId)

  const savedCount = useLiveSavedCount(workspaceId)
  const scheduledCount = useLiveScheduledCount(workspaceId)
  const isDraftsPage = splat === "drafts" || window.location.pathname.endsWith("/drafts")
  const isSavedPage = splat === "saved" || window.location.pathname.endsWith("/saved")
  const isScheduledPage = splat === "scheduled" || window.location.pathname.includes("/scheduled")
  const isActivityPage = splat === "activity" || window.location.pathname.endsWith("/activity")
  const isBoardPage = /^\/w\/[^/]+\/board$/.test(location.pathname)
  const boardHref = useLastBoardHref(workspaceId)
  const boardUnreadStreamCount = useUnreadStreamCount(workspaceId)
  const isMemoryPage = splat === "memory" || location.pathname.endsWith("/memory")
  const isFilesPage = splat === "files" || location.pathname.endsWith("/files")
  const isDocsPage = splat === "docs" || location.pathname.endsWith("/docs")
  const isAgendaPage = splat === "agenda" || location.pathname.endsWith("/agenda")
  const isLabelsPage = splat === "labels" || location.pathname.includes("/labels")
  const isStreamsPage = /^\/w\/[^/]+\/streams(\/|$)/.test(location.pathname)

  const memberStreamIds = useMemo(() => {
    const ids = new Set<string>()
    for (const m of idbStreamMemberships) ids.add(m.streamId)
    return ids
  }, [idbStreamMemberships])

  const joinedAtByStreamId = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of idbStreamMemberships) map.set(m.streamId, m.joinedAt)
    return map
  }, [idbStreamMemberships])

  const mutedStreamIdSet = useMemo(() => new Set(unreadState?.mutedStreamIds ?? []), [unreadState?.mutedStreamIds])
  const dmPeerByStreamId = useMemo(() => new Map(idbDmPeers.map((peer) => [peer.streamId, peer.userId])), [idbDmPeers])
  const sealedStreamIdSignature = useMemo(() => [...collectSealedStreamIds(idbStreams)].sort().join(","), [idbStreams])
  const sealedStreamIds = useMemo(
    () => new Set<string>(sealedStreamIdSignature ? sealedStreamIdSignature.split(",") : []),
    [sealedStreamIdSignature]
  )

  const hiddenStreamIds = useMemo(() => sidebarHiddenStreamIds(idbStreams), [idbStreams])
  const streamsById = useMemo(() => indexStreams(idbStreams), [idbStreams])
  const streamTypeById = useMemo(() => new Map(idbStreams.map((stream) => [stream.id, stream.type])), [idbStreams])

  const streamsWithLoadedDraft = useMemo(
    () => new Set(loadedDraftStreamIdSignature ? loadedDraftStreamIdSignature.split(",") : []),
    [loadedDraftStreamIdSignature]
  )

  const processedStreams = useMemo(() => {
    return idbStreams
      .filter((stream) => isSidebarStreamVisible(stream, memberStreamIds, sealedStreamIds, hiddenStreamIds))
      .map((stream): StreamItemData => {
        const streamWithPreview = { ...stream, lastMessagePreview: stream.lastMessagePreview ?? null }
        const unreadCount = getUnreadCount(stream.id)
        const mentionCount = getMentionCount(stream.id)
        const activityCount = getActivityCount(stream.id)
        const isMuted = mutedStreamIdSet.has(stream.id)
        const urgency = calculateUrgency(streamWithPreview, unreadCount, mentionCount, isMuted, activityCount)
        const section = categorizeStream(streamWithPreview, unreadCount, urgency, activityCount)
        const treeRootId = sidebarTreeRootId(stream, streamsById)
        const dmPeerUserId = dmPeerByStreamId.get(stream.id) ?? dmPeerByStreamId.get(treeRootId ?? "")

        const resolvedDisplayName =
          stream.type === StreamTypes.DM
            ? (resolveDmDisplayName(stream.id, workspaceUsers, idbDmPeers) ?? streamWithPreview.displayName)
            : streamWithPreview.displayName

        return {
          ...streamWithPreview,
          displayName: resolvedDisplayName,
          urgency,
          section,
          dmPeerUserId,
          treeRootId,
          nameDecrypting: isSealedNamePending(streamWithPreview),
          hasLoadedDraft: streamsWithLoadedDraft.has(stream.id),
          unreadReaction: isMuted ? undefined : unreadState?.unreadReactions[stream.id],
        }
      })
  }, [
    idbStreams,
    streamsById,
    sealedStreamIds,
    hiddenStreamIds,
    memberStreamIds,
    mutedStreamIdSet,
    getUnreadCount,
    getMentionCount,
    getActivityCount,
    dmPeerByStreamId,
    idbDmPeers,
    workspaceUsers,
    unreadState,
    workspaceId,
    isSealedNamePending,
    streamsWithLoadedDraft,
  ])

  const hasUserStreamsFromStreams = processedStreams.some((s) => s.type !== StreamTypes.SYSTEM)

  const hasWrittenNote = hasWrittenFirstNote(idbStreams, onboardingStreamId)

  const virtualDmStreams = useMemo(
    () =>
      buildVirtualDmDrafts({
        workspaceId,
        currentUserId: currentUser?.id ?? null,
        workspaceUsers,
        dmPeerUserIds: idbDmPeers.map((peer) => peer.userId),
        isDmOpen: (peerUserId) => guestDmOpen([peerUserId]),
      }),
    [workspaceUsers, idbDmPeers, currentUser, workspaceId, guestDmOpen]
  )

  const hasUserStreams = hasUserStreamsFromStreams || virtualDmStreams.length > 0

  const labelsById = useMemo(() => {
    const map = new Map<string, CachedLabel>()
    for (const label of labels) if (!label.archivedAt) map.set(label.id, label)
    return map
  }, [labels])

  const streamIdsByLabel = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const assignment of labelAssignments) {
      if (assignment.resourceType !== LabelableResourceTypes.STREAM) continue
      const set = map.get(assignment.labelId) ?? new Set<string>()
      set.add(assignment.resourceId)
      map.set(assignment.labelId, set)
    }
    return map
  }, [labelAssignments])

  const hasUnreadSection = useMemo(
    () => sidebarConfig.sections.some((s) => s.spec.kind === "unread"),
    [sidebarConfig.sections]
  )

  const unreadStreamIds = useMemo(() => {
    if (!hasUnreadSection) return EMPTY_UNREAD_IDS
    const ids = new Set<string>()
    for (const stream of processedStreams) {
      if (isInInbox(stream.id)) ids.add(stream.id)
    }
    return ids
  }, [hasUnreadSection, processedStreams, isInInbox])

  const homeHintById = useMemo(() => {
    const map = new Map<string, string>()
    for (const s of sidebarConfig.sections) {
      if (s.spec.kind === "custom") for (const id of s.spec.streamIds) map.set(id, s.spec.name)
    }
    for (const s of sidebarConfig.sections) {
      if (s.spec.kind !== "label") continue
      const label = labelsById.get(s.spec.labelId)
      const ids = streamIdsByLabel.get(s.spec.labelId)
      if (!label || !ids) continue
      for (const id of ids) if (!map.has(id)) map.set(id, label.name)
    }
    return map
  }, [sidebarConfig.sections, labelsById, streamIdsByLabel])

  const inboxArrivedAt = unreadState?.inboxArrivedAt ?? EMPTY_INBOX_ARRIVED_AT

  const resolvedSections = useMemo(
    () =>
      resolveSections(sidebarConfig, {
        processedStreams,
        virtualDmStreams,
        getUnreadCount,
        streamIdsByLabel,
        unreadStreamIds,
        inboxArrivedAt,
        joinedAtByStreamId,
        streamTypeById,
        keptThreadIds,
        heldThreadIds,
      }),
    [
      sidebarConfig,
      processedStreams,
      virtualDmStreams,
      getUnreadCount,
      streamIdsByLabel,
      unreadStreamIds,
      inboxArrivedAt,
      joinedAtByStreamId,
      streamTypeById,
      keptThreadIds,
      heldThreadIds,
    ]
  )

  useEffect(() => {
    const shown: string[] = []
    for (const { section, items } of resolvedSections) {
      if (section.spec.kind === "unread") continue
      for (const item of items) {
        if (item.treeRootId === null) continue
        if (isUnreadStream(item, getUnreadCount(item.id)) || item.unreadReaction || agentActiveStreamIds.has(item.id)) {
          shown.push(item.id)
        }
      }
    }
    holdSidebarThreads(workspaceId, shown)
  }, [workspaceId, resolvedSections, getUnreadCount, agentActiveStreamIds])

  const listStreams = useShared(processedStreams, shareById)
  const listSections = useShared(resolvedSections, shareSections)
  const unreadCounts = useShared(unreadState?.unreadCounts ?? EMPTY_COUNTS, replaceEqualDeep)
  const mentionCounts = useShared(unreadState?.mentionCounts ?? EMPTY_COUNTS, replaceEqualDeep)
  const listUnreadCount = useCallback((streamId: string) => unreadCounts[streamId] ?? 0, [unreadCounts])
  const listMentionCount = useCallback((streamId: string) => mentionCounts[streamId] ?? 0, [mentionCounts])

  const hoverCardStreamIds = useMemo(
    () => (isMobile ? [] : listSections.flatMap(({ items }) => items.map((item) => item.id))),
    [isMobile, listSections]
  )
  useStreamWarmup(hoverCardStreamIds)

  const hasQuickLinksSection = sidebarConfig.sections.some((s) => s.spec.kind === "quicklinks")
  const quickLinksSlot = useMemo<ReactNode>(() => {
    if (!hasQuickLinksSection) return undefined
    return (
      <SidebarQuickLinks
        workspaceId={workspaceId}
        quickLinks={sidebarConfig.quickLinks}
        boardHref={boardHref}
        isBoardPage={isBoardPage}
        boardUnreadStreamCount={boardUnreadStreamCount}
        isDraftsPage={isDraftsPage}
        draftCount={draftCount}
        isSavedPage={isSavedPage}
        savedCount={savedCount}
        isScheduledPage={isScheduledPage}
        scheduledCount={scheduledCount}
        isActivityPage={isActivityPage}
        isMemoryPage={isMemoryPage}
        isFilesPage={isFilesPage}
        isDocsPage={isDocsPage}
        isAgendaPage={isAgendaPage}
        isLabelsPage={isLabelsPage}
        isStreamsPage={isStreamsPage}
        unreadActivityCount={unreadActivityCount}
      />
    )
  }, [
    hasQuickLinksSection,
    workspaceId,
    sidebarConfig.quickLinks,
    boardHref,
    isBoardPage,
    boardUnreadStreamCount,
    isDraftsPage,
    draftCount,
    isSavedPage,
    savedCount,
    isScheduledPage,
    scheduledCount,
    isActivityPage,
    isMemoryPage,
    isFilesPage,
    isDocsPage,
    isAgendaPage,
    isLabelsPage,
    isStreamsPage,
    unreadActivityCount,
  ])

  const handleCreateScratchpad = useStableCallback(async () => {
    try {
      const draftId = await createScratchpad("on")
      collapseOnMobile()
      navigate(`/w/${workspaceId}/s/${draftId}`)
    } catch {
      toast.error("Failed to create scratchpad")
    }
  })

  const gettingStarted = useGettingStarted({
    workspaceId,
    currentUser,
    hasWrittenNote,
    onboardingStreamId,
    memberCount: workspaceUsers.filter(isPickableUser).length,
    onCreateScratchpad: handleCreateScratchpad,
  })

  const hoveredInboxStreamIdRef = useRef<string | null>(null)
  const clearInboxBinding = getEffectiveKeyBinding(
    CLEAR_INBOX_STREAM_ACTION_ID,
    preferencesContext?.preferences?.keyboardShortcuts ?? {}
  )
  const clearInboxKeyHint = clearInboxBinding ? formatKeyBinding(clearInboxBinding) : undefined
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const binding = getEffectiveKeyBinding(
        CLEAR_INBOX_STREAM_ACTION_ID,
        preferencesContext?.preferences?.keyboardShortcuts ?? {}
      )
      if (!isClearInboxShortcutEvent(event, binding)) return
      const targetStreamId = resolveClearInboxTargetStreamId({
        hoveredStreamId: hoveredInboxStreamIdRef.current,
        activeStreamId,
        isInInbox,
      })
      if (!targetStreamId) return
      event.preventDefault()
      clearInbox([targetStreamId])
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [activeStreamId, isInInbox, clearInbox, preferencesContext])

  const handleCreateQuickNote = useStableCallback(async () => {
    const draftId = await createScratchpad("off")
    collapseOnMobile()
    navigate(`/w/${workspaceId}/s/${draftId}`)
  })

  const openCreatedEncryptedScratchpad = async (withAriadne: boolean) => {
    try {
      const streamId = await createEncryptedScratchpad(withAriadne)
      collapseOnMobile()
      navigate(`/w/${workspaceId}/s/${streamId}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create the encrypted scratchpad")
    }
  }

  const handleCreateEncryptedScratchpad = useStableCallback(async (withAriadne: boolean) => {
    if (!currentUser) return
    const session = getE2eSessionState(workspaceId, currentUser.id)
    if (!e2eUnlock || session.status === "unlocked") {
      await openCreatedEncryptedScratchpad(withAriadne)
      return
    }
    const finish = () => void openCreatedEncryptedScratchpad(withAriadne)
    if (session.status === "no-key") {
      e2eUnlock.openSetup({ onComplete: finish })
    } else {
      e2eUnlock.openUnlock({ onUnlocked: finish })
    }
  })

  const scratchpadAddMenuActions = useMemo<SidebarActionItem[]>(
    () => [
      {
        id: "new-scratchpad",
        label: "New Scratchpad",
        icon: ScratchpadIcon,
        onSelect: handleCreateScratchpad,
      },
      {
        id: "new-quick-note",
        label: "New Quick Note",
        icon: QuickNoteIcon,
        onSelect: handleCreateQuickNote,
      },
      {
        id: "new-encrypted-scratchpad",
        label: "New Encrypted Scratchpad",
        icon: Lock,
        onSelect: () => handleCreateEncryptedScratchpad(true),
        separatorBefore: true,
      },
      {
        id: "new-encrypted-quick-note",
        label: "New Encrypted Quick Note",
        icon: Lock,
        onSelect: () => handleCreateEncryptedScratchpad(false),
      },
    ],
    [handleCreateScratchpad, handleCreateQuickNote, handleCreateEncryptedScratchpad]
  )

  const handleCreateChannel = useStableCallback(() => {
    collapseOnMobile()
    openCreateChannel()
  })

  const handleCreateDoc = useStableCallback(async () => {
    if (await createTopLevelDoc()) collapseOnMobile()
  })

  const handleFileStreamToSection = useStableCallback((streamId: string, customSectionId: string) => {
    setSidebarConfig(setStreamCustomSection(sidebarConfig, streamId, customSectionId))
  })

  const handleAssignStreamLabel = useStableCallback((streamId: string, labelId: string) => {
    assignLabel.mutate(
      { labelId, resourceType: LabelableResourceTypes.STREAM, resourceId: streamId },
      {
        onSuccess: () => {
          const unfiled = setStreamCustomSection(sidebarConfig, streamId, null)
          if (unfiled !== sidebarConfig) setSidebarConfig(unfiled)
        },
      }
    )
  })

  const handleSectionViewChange = useStableCallback((sectionId: string, change: SectionViewChange) => {
    let next = sidebarConfig
    if (change.filter !== undefined) next = setSectionFilter(next, sectionId, change.filter)
    if (change.order !== undefined) next = setSectionOrder(next, sectionId, change.order)
    if (change.reverse !== undefined) next = setSectionReverse(next, sectionId, change.reverse)
    if (next !== sidebarConfig) setSidebarConfig(next)
  })

  const removeStreamLabel = (streamId: string, labelId: string) => {
    unassignLabel.mutate({ labelId, resourceType: LabelableResourceTypes.STREAM, resourceId: streamId })
  }

  const handleStreamMovedFromLabel = useStableCallback((streamId: string, sourceLabelId: string) => {
    const label = labelsById.get(sourceLabelId)
    if (!label) return
    const behavior = preferencesContext?.preferences?.labelRemoveOnMove ?? "ask"
    if (behavior === "never") return
    if (behavior === "always") {
      removeStreamLabel(streamId, sourceLabelId)
      return
    }
    setLabelRemovePrompt({ streamId, labelId: sourceLabelId })
  })

  const homeHintFor = useCallback((streamId: string) => homeHintById.get(streamId) ?? null, [homeHintById])
  const handleInboxRowHoverChange = useCallback((streamId: string, hovering: boolean) => {
    if (hovering) {
      hoveredInboxStreamIdRef.current = streamId
    } else if (hoveredInboxStreamIdRef.current === streamId) {
      hoveredInboxStreamIdRef.current = null
    }
  }, [])

  const resolveLabelRemovePrompt = (remove: boolean, remember: boolean) => {
    const prompt = labelRemovePrompt
    setLabelRemovePrompt(null)
    if (!prompt) return
    if (remove) removeStreamLabel(prompt.streamId, prompt.labelId)
    if (remember && preferencesContext) {
      void preferencesContext.updatePreference("labelRemoveOnMove", remove ? "always" : "never")
    }
  }

  if (phase !== "ready") {
    return (
      <SidebarShell
        header={<HeaderSkeleton />}
        body={
          <>
            <QuickLinksSkeleton />
            <StreamListSkeleton />
          </>
        }
      />
    )
  }

  if (isSearchOpen && !isMobile) {
    return <SidebarSearchPanel workspaceId={workspaceId} />
  }

  if (error && idbStreams.length === 0) {
    return (
      <SidebarShell
        header={<HeaderSkeleton />}
        body={
          <div className="flex flex-col items-center justify-center h-full p-4 text-center">
            <p className="text-sm text-muted-foreground mb-3">Failed to load workspace</p>
            <Button variant="outline" onClick={() => syncEngine.retryWorkspace()} className="gap-2">
              <RefreshCw className="h-4 w-4" />
              Retry
            </Button>
          </div>
        }
      />
    )
  }

  const promptStream = labelRemovePrompt
    ? (processedStreams.find((s) => s.id === labelRemovePrompt.streamId) ?? null)
    : null
  const promptStreamName = promptStream ? streamLabel(promptStream, "sidebar") : "This stream"

  return (
    <>
      <SidebarShell
        header={
          <SidebarHeader
            workspaceName={workspace?.name ?? ""}
            workspaceId={workspaceId}
            iconKey={workspace?.iconKey ?? null}
          />
        }
        body={
          <SidebarStreamList
            workspaceId={workspaceId}
            hasError={Boolean(error)}
            hasUserStreams={hasUserStreams}
            activeStreamId={activeStreamId}
            processedStreams={listStreams}
            resolvedSections={listSections}
            labelsById={labelsById}
            getUnreadCount={listUnreadCount}
            getMentionCount={listMentionCount}
            getSectionState={getSectionState}
            toggleSectionState={toggleSectionState}
            onCreateScratchpad={handleCreateScratchpad}
            onCreateChannel={canManageChannels ? handleCreateChannel : undefined}
            onCreateDoc={canCreateTopLevelDoc ? handleCreateDoc : undefined}
            scratchpadAddMenuActions={scratchpadAddMenuActions}
            onFileStreamToSection={handleFileStreamToSection}
            onAssignStreamLabel={handleAssignStreamLabel}
            onStreamMovedFromLabel={handleStreamMovedFromLabel}
            onSectionViewChange={handleSectionViewChange}
            homeHintFor={homeHintFor}
            quickLinksSlot={quickLinksSlot}
            onClearInbox={clearInbox}
            clearInboxKeyHint={clearInboxKeyHint}
            onInboxRowHoverChange={handleInboxRowHoverChange}
          />
        }
        footer={
          <>
            <GettingStarted state={gettingStarted} />
            <SidebarFooter
              workspaceId={workspaceId}
              currentUser={currentUser}
              onCreateScratchpad={handleCreateScratchpad}
              onCreateChannel={canManageChannels ? handleCreateChannel : undefined}
              onCreateDoc={canCreateTopLevelDoc ? handleCreateDoc : undefined}
              scratchpadAddMenuActions={scratchpadAddMenuActions}
              onEditLayout={hasUserStreams ? openLayoutEditor : undefined}
              onShowGettingStarted={gettingStarted.canRestore ? gettingStarted.restore : undefined}
            />
          </>
        }
      />
      <SidebarEditorDialog workspaceId={workspaceId} open={isEditorOpen} onOpenChange={setIsEditorOpen} />
      {labelRemovePrompt && (
        <RemoveLabelDialog
          open
          onOpenChange={(open) => {
            if (!open) setLabelRemovePrompt(null)
          }}
          labelName={labelsById.get(labelRemovePrompt.labelId)?.name ?? "this label"}
          streamName={promptStreamName}
          onResolve={resolveLabelRemovePrompt}
        />
      )}
    </>
  )
})
