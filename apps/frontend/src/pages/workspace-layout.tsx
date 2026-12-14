import {
  useState,
  useEffect,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react"
import { Outlet, useParams, useSearchParams, useMatch, useNavigate, Navigate } from "react-router-dom"
import { AppShell } from "@/components/layout/app-shell"
import { Sidebar, StreamPickProvider } from "@/components/layout/sidebar"
import { streamOfPane } from "@/components/layout/sidebar/stream-pick"
import { AppToastHost } from "@/components/app-update-toast"
import { MentionableMarkdownWrapper } from "@/components/ui/markdown-content"
import type { MentionType } from "@/lib/markdown/mention-context"
import { UserProfileProvider, useUserProfile } from "@/components/user-profile"
import { WorkspaceEmojiProvider } from "@/components/workspace-emoji"
import { WorkspaceCommandListProvider } from "@/components/workspace-command-list"
import { ChannelLinkProvider } from "@/lib/markdown/channel-link-context"
import {
  SocketProvider,
  useSocket,
  useSocketReconnectCount,
  useSocketStatus,
  useWorkspaceService,
  useStreamService,
  useMessageService,
  useScheduledService,
  PanelProvider,
  QuickSwitcherProvider,
  PreferencesProvider,
  SettingsProvider,
  useSettings,
  CoordinatedLoadingProvider,
  CoordinatedLoadingGate,
  MainContentGate,
  SidebarProvider,
  useSidebar,
  TraceProvider,
  useTrace,
  MediaGalleryProvider,
  CodeViewerProvider,
  useCurrentPane,
  isDraftPanel,
  isConversationPanel,
  parseConversationPanel,
} from "@/contexts"
import {
  useKeyboardShortcuts,
  useMentionables,
  usePersistLastLocation,
  useNavigationJournal,
  useRecordNavigationJournal,
  useRebuildLaunchAncestors,
  type JournalStep,
  useAppUpdate,
  useMessageQueue,
  useUnreadTabIndicator,
  useNotificationSweep,
  useVisibleStreams,
  useBackgroundBootstrapSync,
} from "@/hooks"
import { useDecryptStreamNames } from "@/hooks/use-decrypt-stream-names"
import { usePageResume } from "@/hooks/use-page-resume"
import { usePersistStreamConversations } from "@/hooks/use-conversations"
import { usePersistStoredQueryAnswers } from "@/hooks/use-stored-query-answer"
import { setLastWorkspaceId } from "@/lib/last-workspace"
import { useCapturePageviews } from "@/lib/analytics/use-capture-pageviews"
import { isServerStreamId } from "@/lib/stream-ids"
import { useAccountScope, useAuth } from "@/auth"
import { useWorkspaceStreamsSelect, type CachedStream } from "@/stores/workspace-store"
import { isLinkableStreamType } from "@/lib/streams"
import { SyncEngine, SyncEngineContext } from "@/sync/sync-engine"
import { LiveWritesContext } from "@/sync/live-writes-context"
import { applyReactionAnswer } from "@/sync/stream-sync"
import { useFeatureFlag } from "@/hooks/use-feature-flags"
import { useIdbDurabilityFlag } from "@/hooks/use-idb-durability-flag"
import { ReadCommitQueue, ReadCommitQueueContext } from "@/sync/read-commit-queue"
import { useUnreadCounts } from "@/hooks/use-unread-counts"
import { useOpenAside } from "@/hooks/use-open-aside"
import { draftsApi, messagesApi, syncApi } from "@/api"
import { QuickSwitcher, type QuickSwitcherMode } from "@/components/quick-switcher"
import { ComposeOverlayMount } from "@/components/composer/compose-overlay-mount"
import { SettingsDialog } from "@/components/settings"
import { AccountSwitcherDialog, LogoutScopeDialog } from "@/components/account-switcher"
import { StreamMembersDialog } from "@/components/stream-settings/stream-members-dialog"
import { CreateChannelDialog } from "@/components/create-channel"
import { AttachmentExplorer, useExplorerUrlState } from "@/components/attachment-explorer"
import { AgentOutcomesExplorer, useOutcomesUrlState } from "@/components/agent-outcomes"
import { SearchPanelProvider, useSearchPanel } from "@/components/search"
import { ComposeSlotsProvider } from "@/components/panes"
import { E2eUnlockProvider } from "@/components/encryption/e2e-unlock-provider"
import { CallDock, CallLaunchProvider, IncomingCallOverlay } from "@/components/call"
import { RewrapNudgeListener } from "@/components/encryption/rewrap-nudge-listener"
import { TraceDialog } from "@/components/trace"
import { useQueryClient } from "@tanstack/react-query"
import { SyncStatusStore, SyncStatusContext } from "@/sync/sync-status"
import { copyStreamLink, copyConversationLink } from "@/lib/stream-links"
import { PerfCaptureProvider } from "@/lib/perf/context"
import { PerfCaptureConsentGate } from "@/lib/perf/consent"
import { AnalyticsConsentGate } from "@/lib/analytics/gate"
import { AnalyticsConsentBanner } from "@/components/analytics-consent-banner"
import { useResolveOrBounce } from "./use-resolve-or-bounce"
import { NewMessageKeyboardHandler } from "./new-message-keyboard-handler"
import { useNotificationAccountSwitch } from "./use-notification-account-switch"
import { useNotificationActionFailure } from "./use-notification-action-failure"
import { PANEL_PARAM, panelIdsOf, parsePanelLayout } from "@/lib/panel-tabs"
import { useLinkFaviconAnnouncements } from "@/hooks/use-link-favicon-announcements"

const PAGE_RESUME_THRESHOLD_MS = 5_000

interface WorkspaceKeyboardHandlerProps {
  onOpenSwitcher: (mode: QuickSwitcherMode) => void
  currentStreamId: string | undefined
  workspaceId: string
  children: ReactNode
}

function WorkspaceKeyboardHandler({
  onOpenSwitcher,
  currentStreamId,
  workspaceId,
  children,
}: WorkspaceKeyboardHandlerProps) {
  const { openSettings } = useSettings()
  const { open: openExplorer } = useExplorerUrlState()
  const { open: openOutcomes } = useOutcomesUrlState()
  const journal = useNavigationJournal(workspaceId)
  const navigate = useNavigate()
  const stepJournal = (target: JournalStep | null) => {
    if (!target) return
    journal.step(target)
    navigate(target.to, { state: target.state })
  }

  useKeyboardShortcuts({
    openQuickSwitcher: () => onOpenSwitcher("stream"),
    openCommands: () => onOpenSwitcher("command"),
    openSettings: () => openSettings(),
    openAttachmentExplorer: () =>
      openExplorer({
        streamIds: currentStreamId ? [currentStreamId] : [],
      }),
    openAgentAgenda: () =>
      openOutcomes({
        streamIds: currentStreamId ? [currentStreamId] : [],
      }),
    historyBack: () => stepJournal(journal.back),
    historyForward: () => stepJournal(journal.forward),
  })

  return <>{children}</>
}

function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener("online", listener)
      window.addEventListener("offline", listener)
      return () => {
        window.removeEventListener("online", listener)
        window.removeEventListener("offline", listener)
      }
    },
    () => navigator.onLine,
    () => true
  )
}

function StreamLinkKeyboardHandler({
  workspaceId,
  mainStreamId,
}: {
  workspaceId: string
  mainStreamId: string | undefined
}) {
  const panelId = useCurrentPane()

  useKeyboardShortcuts({
    copyStreamLink: () => {
      if (panelId) {
        if (isConversationPanel(panelId)) {
          const conversationId = parseConversationPanel(panelId)
          if (conversationId) {
            void copyConversationLink(workspaceId, conversationId)
            return
          }
        } else if (!isDraftPanel(panelId)) {
          const paneStreamId = streamOfPane(panelId)
          if (paneStreamId) {
            void copyStreamLink(workspaceId, paneStreamId)
            return
          }
        }
      }
      if (mainStreamId) void copyStreamLink(workspaceId, mainStreamId)
    },
  })

  return null
}

function SidebarKeyboardHandler() {
  const { togglePinned } = useSidebar()

  useKeyboardShortcuts({
    toggleSidebar: togglePinned,
  })

  return null
}

function SearchKeyboardHandler() {
  const { openSearch } = useSearchPanel()

  useKeyboardShortcuts({
    openSearch: () => openSearch(),
  })

  return null
}

export function WorkspaceSyncHandler({
  workspaceId,
  visibleStreamIds,
  children,
}: {
  workspaceId: string
  visibleStreamIds: string[]
  children: ReactNode
}) {
  const socket = useSocket()
  const socketStatus = useSocketStatus()
  const reconnectCount = useSocketReconnectCount()
  const queryClient = useQueryClient()
  const workspaceService = useWorkspaceService()
  const streamService = useStreamService()
  const messageService = useMessageService()
  const scheduledService = useScheduledService()
  const syncStatusStore = useContext(SyncStatusContext)
  const { user } = useAuth()
  const { activeWorkosUserId } = useAccountScope()
  const isOnline = useOnlineStatus()
  const { streamId: currentStreamId } = useParams<{ streamId: string }>()
  const wasOfflineRef = useRef(!navigator.onLine)
  const syncEngineRef = useRef<SyncEngine | null>(null)
  let syncEngine = syncEngineRef.current
  if (!syncEngine || syncEngine.isDestroyed) {
    syncEngine = new SyncEngine({
      workspaceId,
      syncStatus: syncStatusStore!,
      queryClient,
      workspaceService: {
        bootstrap: (id, opts) => workspaceService.bootstrap(id, { ...opts, accountId: activeWorkosUserId }),
      },
      streamService,
      messageService,
      reactionService: {
        add: async (wid: string, mid: string, emoji: string) =>
          applyReactionAnswer(wid, await messagesApi.addReaction(wid, mid, emoji), "added"),
        remove: async (wid: string, mid: string, emoji: string) =>
          applyReactionAnswer(wid, await messagesApi.removeReaction(wid, mid, emoji), "removed"),
      },
      scheduledService: {
        create: scheduledService.create,
        delete: scheduledService.delete,
        sendNow: scheduledService.sendNow,
      },
      draftsService: {
        list: (wid: string) => draftsApi.list(wid),
        upsert: draftsApi.upsert,
        resolve: draftsApi.resolve,
        delete: draftsApi.delete,
      },
      syncService: syncApi,
    })
    syncEngineRef.current = syncEngine
  }

  useEffect(() => {
    syncEngine.setCurrentStreamId(currentStreamId)
  }, [syncEngine, currentStreamId])

  useEffect(() => {
    syncEngine.setVisibleStreamIds(visibleStreamIds)
  }, [syncEngine, visibleStreamIds])

  const batchedLiveWrites = useFeatureFlag(workspaceId, "batchedLiveWrites") === "on"
  useEffect(() => {
    syncEngine.setBatchedLiveWrites(batchedLiveWrites)
  }, [syncEngine, batchedLiveWrites])

  useIdbDurabilityFlag(workspaceId)

  useEffect(() => {
    syncEngine.setCurrentUser(user)
  }, [syncEngine, user])

  useEffect(() => {
    if (!socket || socketStatus !== "connected") {
      syncEngine.onDisconnect()
      return
    }

    void syncEngine.onConnect(socket)
  }, [socket, socketStatus, syncEngine, reconnectCount])

  useEffect(() => {
    if (!socket) {
      wasOfflineRef.current = !isOnline
      return
    }

    if (!isOnline) {
      wasOfflineRef.current = true
      syncEngine.onDisconnect()
      return
    }

    const wasOffline = wasOfflineRef.current
    wasOfflineRef.current = false

    if (wasOffline) {
      void syncEngine.refreshAfterConnectivityResume()
    }
  }, [isOnline, socket, syncEngine])

  usePageResume((awayDurationMs) => {
    if (awayDurationMs < PAGE_RESUME_THRESHOLD_MS) {
      void syncEngine.refreshVisibleEventReads()
      return
    }
    void syncEngine.handlePageResume()
  }, 0)

  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      queueMicrotask(() => {
        if (!mountedRef.current) syncEngineRef.current?.destroy()
      })
    }
  }, [])

  useNotificationAccountSwitch(workspaceId)
  useNotificationActionFailure()

  useResolveOrBounce(workspaceId, syncEngine)

  const { markAsRead } = useUnreadCounts(workspaceId)
  const readCommitQueueRef = useRef<ReadCommitQueue | null>(null)
  let readCommitQueue = readCommitQueueRef.current
  if (!readCommitQueue || readCommitQueue.isDisposed) {
    readCommitQueue = new ReadCommitQueue({ commitRef: { current: markAsRead } })
    readCommitQueueRef.current = readCommitQueue
  }
  readCommitQueue.commitRef.current = markAsRead
  useEffect(() => {
    return () => {
      readCommitQueueRef.current?.dispose()
    }
  }, [])

  return (
    <SyncEngineContext.Provider value={syncEngine}>
      <LiveWritesContext.Provider value={syncEngine.getLiveWrites()}>
        <ReadCommitQueueContext.Provider value={readCommitQueue}>{children}</ReadCommitQueueContext.Provider>
      </LiveWritesContext.Provider>
    </SyncEngineContext.Provider>
  )
}

function MessageQueueHandler({ workspaceId }: { workspaceId: string }) {
  useMessageQueue(workspaceId)
  return null
}

function StreamNameDecryptor({ workspaceId }: { workspaceId: string }) {
  useDecryptStreamNames(workspaceId)
  return null
}

function LinkFaviconAnnouncements({ workspaceId }: { workspaceId: string }) {
  useLinkFaviconAnnouncements(workspaceId)
  return null
}

function UnreadTabIndicator({ workspaceId }: { workspaceId: string }) {
  useUnreadTabIndicator(workspaceId)
  return null
}

function NotificationSweeper({ workspaceId }: { workspaceId: string }) {
  useNotificationSweep(workspaceId)
  return null
}

function QueryCachePersisters() {
  usePersistStreamConversations()
  usePersistStoredQueryAnswers()
  return null
}

function VisibleStreamPresence({ workspaceId, streamIds }: { workspaceId: string; streamIds: string[] }) {
  useVisibleStreams(workspaceId, streamIds.filter(isServerStreamId))
  return null
}

function AppUpdateChecker() {
  const reconnectCount = useSocketReconnectCount()
  const { check } = useAppUpdate()
  const checkRef = useRef(check)
  checkRef.current = check

  useEffect(() => {
    if (reconnectCount === 0) return
    void checkRef.current()
  }, [reconnectCount])

  return null
}

function FreshnessWatchers() {
  useBackgroundBootstrapSync()
  return null
}

function LocationRecorders({ workspaceId }: { workspaceId: string }) {
  usePersistLastLocation(workspaceId)
  useRecordNavigationJournal(workspaceId)
  useRebuildLaunchAncestors(workspaceId)
  return null
}

function TraceDialogContainer() {
  const { isOpen } = useTrace()

  if (!isOpen) {
    return null
  }

  return <TraceDialog />
}

function MentionableWrapper({ children }: { children: ReactNode }) {
  const { mentionables } = useMentionables()
  const { openUserProfile } = useUserProfile()

  const handleMentionClick = useCallback(
    (slug: string, type: MentionType, id?: string) => {
      if (type !== "user" && type !== "me") return
      if (id) {
        openUserProfile(id)
        return
      }
      const mentionable = mentionables.find((m) => m.slug === slug)
      if (mentionable) openUserProfile(mentionable.id)
    },
    [mentionables, openUserProfile]
  )

  return (
    <MentionableMarkdownWrapper mentionables={mentionables} onMentionClick={handleMentionClick}>
      {children}
    </MentionableMarkdownWrapper>
  )
}

function pickLinkTargets(streams: CachedStream[]) {
  return streams
    .filter((stream) => isLinkableStreamType(stream.type))
    .map(({ id, type, slug, displayName }) => ({ id, type, slug, displayName }))
}

function WorkspaceChannelLinkProvider({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const streams = useWorkspaceStreamsSelect(workspaceId, pickLinkTargets)
  return (
    <ChannelLinkProvider workspaceId={workspaceId} streams={streams}>
      {children}
    </ChannelLinkProvider>
  )
}

function WorkspaceQuickSwitcher(props: Omit<ComponentProps<typeof QuickSwitcher>, "openAside">) {
  const openAside = useOpenAside(props.workspaceId)
  const openAsideOnStream = useCallback(
    (streamId: string) => openAside({ kind: "stream", hostStreamId: streamId }),
    [openAside]
  )
  return <QuickSwitcher {...props} openAside={openAsideOnStream} />
}

export function WorkspaceLayout() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  return <WorkspaceLayoutContent key={workspaceId} />
}

function WorkspaceLayoutContent() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const [searchParams] = useSearchParams()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [switcherMode, setSwitcherMode] = useState<QuickSwitcherMode>("stream")
  const { user, loading: authLoading } = useAuth()

  const streamMatch = useMatch("/w/:workspaceId/s/:streamId")
  const streamId = streamMatch?.params.streamId

  const panelValue = searchParams.get(PANEL_PARAM)
  const streamIds = useMemo(
    () => [streamId, ...panelIdsOf(parsePanelLayout(panelValue))].filter((id): id is string => Boolean(id)),
    [streamId, panelValue]
  )
  const onScreenStreamIds = useMemo(
    () =>
      [
        streamId,
        ...parsePanelLayout(panelValue).columns.flatMap((column) => column.map(({ active }) => active)),
      ].filter((id): id is string => Boolean(id)),
    [streamId, panelValue]
  )
  const mainStreamIds = useMemo(() => (streamId ? [streamId] : []), [streamId])
  const coordinatedStreamIds = useMemo(() => onScreenStreamIds.filter(isServerStreamId), [onScreenStreamIds])

  useCapturePageviews()

  useEffect(() => {
    if (workspaceId && user) {
      setLastWorkspaceId(user.id, workspaceId)
    }
  }, [workspaceId, user])

  const openSwitcher = useCallback((mode: QuickSwitcherMode) => {
    setSwitcherMode(mode)
    setSwitcherOpen(true)
  }, [])

  const syncStatusStore = useMemo(() => new SyncStatusStore(), [workspaceId])

  if (!workspaceId) {
    return null
  }

  if (authLoading) {
    return null
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  return (
    <SyncStatusContext.Provider value={syncStatusStore}>
      <PerfCaptureProvider>
        <SocketProvider workspaceId={workspaceId}>
          <WorkspaceSyncHandler workspaceId={workspaceId} visibleStreamIds={streamIds}>
            <UnreadTabIndicator workspaceId={workspaceId} />
            <LinkFaviconAnnouncements workspaceId={workspaceId} />
            <NotificationSweeper workspaceId={workspaceId} />
            <VisibleStreamPresence workspaceId={workspaceId} streamIds={mainStreamIds} />
            <AppUpdateChecker />
            <FreshnessWatchers />
            <MessageQueueHandler workspaceId={workspaceId} />
            <StreamNameDecryptor workspaceId={workspaceId} />
            <QueryCachePersisters />
            <CoordinatedLoadingProvider workspaceId={workspaceId} streamIds={coordinatedStreamIds}>
              <WorkspaceChannelLinkProvider workspaceId={workspaceId}>
                <CallLaunchProvider>
                  <SettingsProvider>
                    <PreferencesProvider workspaceId={workspaceId}>
                      <WorkspaceEmojiProvider workspaceId={workspaceId}>
                        <UserProfileProvider>
                          <MentionableWrapper>
                            <WorkspaceCommandListProvider workspaceId={workspaceId}>
                              <WorkspaceKeyboardHandler
                                onOpenSwitcher={openSwitcher}
                                currentStreamId={streamId}
                                workspaceId={workspaceId}
                              >
                                <E2eUnlockProvider workspaceId={workspaceId}>
                                  <QuickSwitcherProvider openSwitcher={openSwitcher}>
                                    <PanelProvider>
                                      <ComposeSlotsProvider>
                                        <PerfCaptureConsentGate workspaceId={workspaceId} />
                                        <AnalyticsConsentGate workspaceId={workspaceId} />
                                        <AnalyticsConsentBanner workspaceId={workspaceId} />
                                        <StreamLinkKeyboardHandler workspaceId={workspaceId} mainStreamId={streamId} />
                                        <NewMessageKeyboardHandler workspaceId={workspaceId} mainStreamId={streamId} />
                                        <RewrapNudgeListener workspaceId={workspaceId} />
                                        <MediaGalleryProvider>
                                          <CodeViewerProvider>
                                            <TraceProvider>
                                              <SidebarProvider>
                                                <SearchPanelProvider workspaceId={workspaceId}>
                                                  <StreamPickProvider workspaceId={workspaceId}>
                                                    <SidebarKeyboardHandler />
                                                    <SearchKeyboardHandler />
                                                    <CoordinatedLoadingGate>
                                                      <AppShell sidebar={<Sidebar workspaceId={workspaceId} />}>
                                                        <MainContentGate>
                                                          <Outlet />
                                                        </MainContentGate>
                                                      </AppShell>
                                                    </CoordinatedLoadingGate>
                                                    <WorkspaceQuickSwitcher
                                                      workspaceId={workspaceId}
                                                      open={switcherOpen}
                                                      onOpenChange={setSwitcherOpen}
                                                      initialMode={switcherMode}
                                                      currentStreamId={streamId}
                                                    />
                                                    <ComposeOverlayMount workspaceId={workspaceId} />
                                                  </StreamPickProvider>
                                                </SearchPanelProvider>
                                              </SidebarProvider>
                                              <SettingsDialog />
                                              <AccountSwitcherDialog />
                                              <LogoutScopeDialog />
                                              <StreamMembersDialog workspaceId={workspaceId} />
                                              <CreateChannelDialog workspaceId={workspaceId} />
                                              <AttachmentExplorer workspaceId={workspaceId} />
                                              <AgentOutcomesExplorer workspaceId={workspaceId} />
                                              <TraceDialogContainer />
                                              <AppToastHost />
                                            </TraceProvider>
                                          </CodeViewerProvider>
                                        </MediaGalleryProvider>
                                      </ComposeSlotsProvider>
                                    </PanelProvider>
                                  </QuickSwitcherProvider>
                                </E2eUnlockProvider>
                              </WorkspaceKeyboardHandler>
                            </WorkspaceCommandListProvider>
                          </MentionableWrapper>
                        </UserProfileProvider>
                      </WorkspaceEmojiProvider>
                    </PreferencesProvider>
                    <CallDock />
                    <IncomingCallOverlay workspaceId={workspaceId} />
                  </SettingsProvider>
                </CallLaunchProvider>
              </WorkspaceChannelLinkProvider>
            </CoordinatedLoadingProvider>
          </WorkspaceSyncHandler>
        </SocketProvider>
        <LocationRecorders workspaceId={workspaceId} />
      </PerfCaptureProvider>
    </SyncStatusContext.Provider>
  )
}
