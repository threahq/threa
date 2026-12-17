import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { usePreloadImages } from "@/hooks/use-preload-images"
import { useCoordinatedStreamQueries } from "@/hooks/use-coordinated-stream-queries"
import { useSealedNamePendingResolver } from "@/hooks/use-decrypted-stream-name"
import {
  hasSeededWorkspaceCache,
  seedCacheFromIdb,
  useWorkspaceBots,
  useWorkspaceDmPeers,
  useWorkspaceFromStore,
  useWorkspaceMetadata,
  useWorkspacePersonas,
  useWorkspaceSidebarConfig,
  useWorkspaceStreamMemberships,
  useWorkspaceStreams,
  useWorkspaceUnreadState,
  useWorkspaceUsers,
  type CachedUnreadState,
} from "@/stores/workspace-store"
import { hasSeededDraftCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { reconcileStagedDrafts } from "@/sync/draft-sync"
import { useSyncSnapshot, useSyncStatus } from "@/sync/sync-status"
import { debugBootstrap, isBootstrapDebugEnabled } from "@/lib/bootstrap-debug"
import { useEmojiSheetStatus } from "@/lib/emoji-sheets"
import {
  QUERY_LOAD_STATE,
  getQueryLoadState,
  isQueryLoadStateLoading,
  shouldSuppressBootstrapError,
} from "@/lib/query-load-state"
import { StreamContentSkeleton } from "@/components/loading"
import { ApiError } from "@/api/client"
import { markInitialRevealComplete } from "@/sync/reveal-gate"
import { createSelectorContext } from "@/lib/selector-context"
import { isServerStreamId } from "@/lib/stream-ids"
import { getAvatarUrl } from "@threahq/types"
import { OTHER_WORKSPACE_ICON_TILES, OWN_WORKSPACE_ICON_TILES, workspaceIconUrls } from "@/lib/workspace-icons"
import { cn } from "@/lib/utils"

export type CoordinatedPhase = "loading" | "skeleton" | "ready"

export type StreamState = "idle" | "loading" | "error"

interface StreamError {
  streamId: string
  status: number
  error: Error
}

interface CoordinatedLoadingContextValue {
  phase: CoordinatedPhase

  hasErrors: boolean

  getStreamState: (streamId: string) => StreamState

  getStreamError: (streamId: string) => StreamError | undefined

  isLoading: boolean

  showLoadingIndicator: boolean

  contentMounted: boolean

  setRevealParticipant: (key: string, participant: RevealParticipantState | null) => void
}

interface RevealParticipantState {
  label: string
  ready: boolean
}

const pickUnreadStateId = (state: CachedUnreadState) => state.id

const CoordinatedLoadingContext = createSelectorContext<CoordinatedLoadingContextValue | null>(null)

interface CoordinatedLoadingProviderProps {
  workspaceId: string
  streamIds: string[]
  children: ReactNode
}

export const LOADING_DELAY_MS = 300

export const SKELETON_DELAY_MS = 600

const configuredRevealCapMs = Number(import.meta.env.VITE_COORDINATED_REVEAL_CAP_MS)
export const REVEAL_CAP_MS =
  Number.isFinite(configuredRevealCapMs) && configuredRevealCapMs > 0 ? configuredRevealCapMs : 3000

export function useCoordinatedPhase({
  isLoading,
  isReady,
}: {
  isLoading: boolean
  isReady: boolean
}): CoordinatedPhase {
  const [showSkeleton, setShowSkeleton] = useState(false)

  useEffect(() => {
    if (isReady) {
      setShowSkeleton(false)
      return
    }
    if (!isLoading) return

    const timer = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [isLoading, isReady])

  if (isReady) return "ready"
  return showSkeleton ? "skeleton" : "loading"
}

export function CoordinatedLoadingProvider({ workspaceId, streamIds, children }: CoordinatedLoadingProviderProps) {
  const [showLoadingIndicator, setShowLoadingIndicator] = useState(false)
  const [contentMounted, setContentMounted] = useState(false)
  const [isReady, setIsReady] = useState(false)
  const participantsRef = useRef(new Map<string, RevealParticipantState>())
  const [participantsVersion, bumpParticipants] = useReducer((version: number) => version + 1, 0)
  const [primedWorkspaceId, setPrimedWorkspaceId] = useState<string | null>(null)
  const [primedDraftWorkspaceId, setPrimedDraftWorkspaceId] = useState<string | null>(null)
  const idbCachePrimed = primedWorkspaceId === workspaceId
  const loadingIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hideIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const loggedSuppressedStreamErrorsRef = useRef(new Set<string>())
  const hasSettledInitialSyncRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    seedCacheFromIdb(workspaceId).then((hasData) => {
      if (!cancelled && hasData) setPrimedWorkspaceId(workspaceId)
    })
    return () => {
      cancelled = true
    }
  }, [workspaceId])

  useEffect(() => {
    let cancelled = false
    const run = async () => {
      try {
        await reconcileStagedDrafts(workspaceId)
      } catch (err) {
        console.error("Failed to recover staged drafts", err)
      }
      await seedDraftCacheFromIdb(workspaceId)
      if (!cancelled) setPrimedDraftWorkspaceId(workspaceId)
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [workspaceId])

  const workspaceSyncStatus = useSyncStatus(`workspace:${workspaceId}`)
  const syncSnapshot = useSyncSnapshot()
  const isAnySyncing = useMemo(
    () => Array.from(syncSnapshot.statuses.values()).some((status) => status === "syncing"),
    [syncSnapshot]
  )
  const { loadState: streamsLoadState, results } = useCoordinatedStreamQueries(workspaceId, streamIds)
  const serverStreamIds = useMemo(() => streamIds.filter(isServerStreamId), [streamIds])

  const idbWorkspace = useWorkspaceFromStore(workspaceId)
  const idbStreams = useWorkspaceStreams(workspaceId)
  const idbUsers = useWorkspaceUsers(workspaceId)
  const idbMemberships = useWorkspaceStreamMemberships(workspaceId)
  const idbDmPeers = useWorkspaceDmPeers(workspaceId)
  const idbPersonas = useWorkspacePersonas(workspaceId)
  const idbBots = useWorkspaceBots(workspaceId)
  const hasUnreadState = useWorkspaceUnreadState(workspaceId, pickUnreadStateId) !== undefined
  const idbMetadata = useWorkspaceMetadata(workspaceId)
  const idbSidebarConfig = useWorkspaceSidebarConfig(workspaceId)
  const isSealedNamePending = useSealedNamePendingResolver(workspaceId)
  const streamById = useMemo(() => new Map(idbStreams.map((stream) => [stream.id, stream])), [idbStreams])
  const sealedNamesPending = useMemo(
    () => serverStreamIds.some((id) => isSealedNamePending(streamById.get(id))),
    [serverStreamIds, isSealedNamePending, streamById]
  )
  const workspaceDataReady =
    hasSeededWorkspaceCache(workspaceId) &&
    !!idbWorkspace &&
    hasUnreadState &&
    idbMetadata !== undefined &&
    idbSidebarConfig !== undefined
  const draftDataReady = primedDraftWorkspaceId === workspaceId && hasSeededDraftCache(workspaceId)
  const streamQueryStates = useMemo(
    () =>
      serverStreamIds.map((streamId, index) => {
        const result = results[index]
        const cachedStream = streamById.get(streamId)
        const hasStreamRecord = !!cachedStream || result?.data?.stream?.id === streamId
        const hasUsableLocalData = hasStreamRecord && (idbCachePrimed || result?.data !== undefined)
        return {
          streamId,
          result,
          hasStreamRecord,
          hasUsableLocalData,
          suppressError: shouldSuppressBootstrapError(result?.error, hasUsableLocalData),
        }
      }),
    [results, serverStreamIds, streamById, idbCachePrimed]
  )
  const visibleStreamIdsReady = streamQueryStates.every((state) => state.hasUsableLocalData)
  const canBypassVisibleStreamNetwork = idbCachePrimed && visibleStreamIdsReady
  const workspaceLoading = !workspaceDataReady && workspaceSyncStatus !== "error"
  const streamsLoading = !canBypassVisibleStreamNetwork && isQueryLoadStateLoading(streamsLoadState)
  const draftsLoading = !draftDataReady
  const suppressedStreamErrors = useMemo(
    () => streamQueryStates.filter((state) => state.suppressError && state.result?.error),
    [streamQueryStates]
  )

  const avatarUrls = useMemo(() => {
    return idbUsers
      .map((u) => getAvatarUrl(workspaceId, u.avatarUrl, 64))
      .filter((url): url is string => url !== undefined)
  }, [idbUsers, workspaceId])
  const avatarsReady = usePreloadImages(avatarUrls)

  const revealReady = avatarsReady || idbCachePrimed

  const customEmojiUrls = useMemo(
    () =>
      (idbMetadata?.emojis ?? [])
        .map((entry) => entry.imageUrl)
        .filter((url): url is string => url !== undefined && url !== null),
    [idbMetadata]
  )
  const customEmojiSettled = usePreloadImages(customEmojiUrls)

  const otherWorkspaces = idbMetadata?.otherWorkspaces
  const ownIconKey = idbWorkspace?.iconKey
  const workspaceIconUrlList = useMemo(
    () => [
      ...workspaceIconUrls([{ workspaceId, iconKey: ownIconKey }], OWN_WORKSPACE_ICON_TILES),
      ...workspaceIconUrls(
        (otherWorkspaces ?? []).map((workspace) => ({ workspaceId: workspace.id, iconKey: workspace.iconKey })),
        OTHER_WORKSPACE_ICON_TILES
      ),
    ],
    [workspaceId, ownIconKey, otherWorkspaces]
  )
  const workspaceIconsSettled = usePreloadImages(workspaceIconUrlList)

  const emojiSheetsSettled = useEmojiSheetStatus() !== "loading"
  const imagesSettled = revealReady && emojiSheetsSettled && customEmojiSettled && workspaceIconsSettled

  const dataLoading =
    workspaceLoading ||
    (!contentMounted && streamsLoading) ||
    draftsLoading ||
    (!contentMounted && sealedNamesPending) ||
    (isReady && hasSettledInitialSyncRef.current && isAnySyncing)
  const isLoading = dataLoading || (contentMounted ? !isReady : !imagesSettled)

  const phase = useCoordinatedPhase({ isLoading, isReady })

  if (isBootstrapDebugEnabled()) {
    debugBootstrap("Coordinated loading state", {
      workspaceId,
      streamIds,
      serverStreamIds,
      workspaceSyncStatus,
      streamsLoadState,
      hasSeededWorkspaceCache: hasSeededWorkspaceCache(workspaceId),
      hasSeededDraftCache: hasSeededDraftCache(workspaceId),
      idbCachePrimed,
      workspaceDataReady,
      draftDataReady,
      visibleStreamIdsReady,
      suppressedStreamErrors: suppressedStreamErrors.map((state) => ({
        streamId: state.streamId,
        message: state.result?.error?.message ?? "unknown error",
      })),
      workspaceRecordReady: !!idbWorkspace,
      streamCount: idbStreams.length,
      userCount: idbUsers.length,
      membershipCount: idbMemberships.length,
      dmPeerCount: idbDmPeers.length,
      personaCount: idbPersonas.length,
      botCount: idbBots.length,
      hasUnreadState,
      hasMetadata: idbMetadata !== undefined,
      hasSidebarConfig: idbSidebarConfig !== undefined,
      workspaceLoading,
      streamsLoading,
      draftsLoading,
      sealedNamesPending,
      isAnySyncing,
      isLoading,
      contentMounted,
      isReady,
      phase,
      showLoadingIndicator,
    })
  }

  useEffect(() => {
    if (!import.meta.env.DEV) return

    for (const state of suppressedStreamErrors) {
      if (!state.result?.error) continue
      const key = `${workspaceId}:${state.streamId}:${state.result.error.message}`
      if (loggedSuppressedStreamErrorsRef.current.has(key)) continue
      loggedSuppressedStreamErrorsRef.current.add(key)
      console.warn(
        `[CoordinatedLoading] Suppressing stream bootstrap error for ${state.streamId} because cached data is available`,
        state.result.error
      )
    }
  }, [suppressedStreamErrors, workspaceId])

  useEffect(() => {
    if (!dataLoading && imagesSettled) setContentMounted(true)
  }, [dataLoading, imagesSettled])

  const setRevealParticipant = useCallback((key: string, participant: RevealParticipantState | null) => {
    const participants = participantsRef.current
    if (participant) participants.set(key, participant)
    else participants.delete(key)
    bumpParticipants()
  }, [])

  useEffect(() => {
    if (!contentMounted || isReady) return
    const frame = requestAnimationFrame(() => {
      if ([...participantsRef.current.values()].every((participant) => participant.ready)) setIsReady(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [contentMounted, isReady, participantsVersion])

  useEffect(() => {
    if (!contentMounted || isReady) return
    const timer = setTimeout(() => {
      const waiting = [...participantsRef.current.values()].filter((participant) => !participant.ready)
      if (waiting.length > 0) {
        console.warn(
          `[CoordinatedLoading] Revealing without ${waiting.map((participant) => participant.label).join(", ")} after ${REVEAL_CAP_MS}ms`
        )
      }
      setIsReady(true)
    }, REVEAL_CAP_MS)
    return () => clearTimeout(timer)
  }, [contentMounted, isReady])

  useEffect(() => {
    if (contentMounted) markInitialRevealComplete(workspaceId)
  }, [contentMounted, workspaceId])

  useEffect(() => {
    if (isReady && !isAnySyncing) hasSettledInitialSyncRef.current = true
  }, [isReady, isAnySyncing])

  useEffect(() => {
    if (isLoading) {
      if (hideIndicatorTimerRef.current) {
        clearTimeout(hideIndicatorTimerRef.current)
        hideIndicatorTimerRef.current = null
      }
      loadingIndicatorTimerRef.current = setTimeout(() => {
        setShowLoadingIndicator(true)
      }, LOADING_DELAY_MS)
    } else {
      if (loadingIndicatorTimerRef.current) {
        clearTimeout(loadingIndicatorTimerRef.current)
        loadingIndicatorTimerRef.current = null
      }
      hideIndicatorTimerRef.current = setTimeout(() => setShowLoadingIndicator(false), 100)
    }

    return () => {
      if (loadingIndicatorTimerRef.current) {
        clearTimeout(loadingIndicatorTimerRef.current)
      }
      if (hideIndicatorTimerRef.current) {
        clearTimeout(hideIndicatorTimerRef.current)
      }
    }
  }, [isLoading])

  const nextStreamStateMap = useMemo(() => {
    const map: StreamLoadStates = new Map()

    streamQueryStates.forEach((state) => {
      const syncStatus = syncSnapshot.statuses.get(`stream:${state.streamId}`) ?? "idle"
      const syncError = syncSnapshot.errors.get(`stream:${state.streamId}`) ?? null
      const loadState = state.result
        ? getQueryLoadState(state.result.status, state.result.fetchStatus)
        : QUERY_LOAD_STATE.READY

      if (!state.result && !syncError && syncStatus === "idle") return

      map.set(state.streamId, {
        isLoading:
          !syncError &&
          (syncStatus === "syncing" ||
            (state.result ? isQueryLoadStateLoading(loadState) && !state.result.isError : false)),
        error: syncError?.error ?? (state.suppressError ? null : (state.result?.error ?? null)),
      })
    })

    return map
  }, [streamQueryStates, syncSnapshot])
  const streamStateMap = useStableWhile(nextStreamStateMap, sameStreamStates)

  const nextStreamErrors = useMemo<StreamError[]>(() => {
    return streamQueryStates
      .map((state) => {
        const syncError = syncSnapshot.errors.get(`stream:${state.streamId}`)
        if (syncError) {
          return {
            streamId: state.streamId,
            status: syncError.status ?? 500,
            error: syncError.error,
          }
        }
        if (!state.result?.error || state.suppressError) return null
        const status = ApiError.isApiError(state.result.error) ? state.result.error.status : 500
        return { streamId: state.streamId, status, error: state.result.error }
      })
      .filter((e): e is StreamError => e !== null)
  }, [streamQueryStates, syncSnapshot])
  const streamErrors = useStableWhile(nextStreamErrors, sameStreamErrors)

  const getStreamState = useMemo(
    () =>
      (streamId: string): StreamState => {
        if (!isReady) return "idle"

        if (!isServerStreamId(streamId)) return "idle"

        const state = streamStateMap.get(streamId)
        if (!state) return "idle"
        if (state.error) return "error"
        if (state.isLoading) return "loading"
        return "idle"
      },
    [isReady, streamStateMap]
  )

  const getStreamError = useMemo(
    () => (streamId: string) => streamErrors.find((e) => e.streamId === streamId),
    [streamErrors]
  )

  const hasErrors = streamErrors.length > 0

  const value = useMemo<CoordinatedLoadingContextValue>(
    () => ({
      phase,
      hasErrors,
      getStreamState,
      getStreamError,
      isLoading,
      showLoadingIndicator,
      contentMounted,
      setRevealParticipant,
    }),
    [
      phase,
      hasErrors,
      getStreamState,
      getStreamError,
      isLoading,
      showLoadingIndicator,
      contentMounted,
      setRevealParticipant,
    ]
  )

  return <CoordinatedLoadingContext.Provider value={value}>{children}</CoordinatedLoadingContext.Provider>
}

function useStableWhile<T>(next: T, isSame: (previous: T, next: T) => boolean): T {
  const ref = useRef(next)
  if (ref.current !== next && !isSame(ref.current, next)) ref.current = next
  return ref.current
}

type StreamLoadStates = Map<string, { isLoading: boolean; error: Error | null }>

function sameStreamStates(previous: StreamLoadStates, next: StreamLoadStates): boolean {
  if (previous.size !== next.size) return false
  for (const [streamId, state] of next) {
    const before = previous.get(streamId)
    if (!before || before.isLoading !== state.isLoading || before.error !== state.error) return false
  }
  return true
}

function sameStreamErrors(previous: StreamError[], next: StreamError[]): boolean {
  return (
    previous.length === next.length &&
    next.every((error, index) => {
      const before = previous[index]
      return before.streamId === error.streamId && before.status === error.status && before.error === error.error
    })
  )
}

export function useCoordinatedLoading<T>(select: (value: CoordinatedLoadingContextValue) => T): T {
  return CoordinatedLoadingContext.useSelector((value) => {
    if (!value) {
      throw new Error("useCoordinatedLoading must be used within a CoordinatedLoadingProvider")
    }
    return select(value)
  })
}

const RevealReadyContext = createContext<((ready: boolean) => void) | null>(null)

export function RevealParticipant({
  label,
  covered,
  children,
}: {
  label: string
  covered: boolean
  children: ReactNode
}) {
  const key = useId()
  const [ready, setReady] = useState(false)
  const setParticipant = CoordinatedLoadingContext.useSelector((loading) => loading?.setRevealParticipant ?? null)
  const revealed = CoordinatedLoadingContext.useSelector((loading) => !loading || loading.phase === "ready")
  useLayoutEffect(() => {
    if (covered || revealed || !setParticipant) return
    setParticipant(key, { label, ready })
    return () => setParticipant(key, null)
  }, [setParticipant, key, label, ready, covered, revealed])
  return <RevealReadyContext.Provider value={setReady}>{children}</RevealReadyContext.Provider>
}

export function useRevealReady(ready: boolean) {
  const setReady = useContext(RevealReadyContext)
  useLayoutEffect(() => {
    if (ready) setReady?.(true)
  }, [ready, setReady])
}

export const HIDDEN_CHILDREN = "[&>*]:pointer-events-none [&>*]:opacity-0"

function HiddenUnder({ hidden, cover, children }: { hidden: boolean; cover: ReactNode; children: ReactNode }) {
  return (
    <>
      <div className={cn("contents", hidden && HIDDEN_CHILDREN)}>{children}</div>
      {cover && <div className="absolute inset-0 z-10 bg-background">{cover}</div>}
    </>
  )
}

export function RevealOnReady({
  revealed,
  onReveal,
  fallback,
  children,
}: {
  revealed: boolean
  onReveal: () => void
  fallback: ReactNode
  children: ReactNode
}) {
  const outer = useContext(RevealReadyContext)
  const report = useCallback(
    (value: boolean) => {
      if (value) onReveal()
      outer?.(value)
    },
    [outer, onReveal]
  )
  useEffect(() => {
    if (revealed) return
    const timer = setTimeout(onReveal, REVEAL_CAP_MS)
    return () => clearTimeout(timer)
  }, [revealed, onReveal])
  return (
    <RevealReadyContext.Provider value={report}>
      <HiddenUnder hidden={!revealed} cover={!revealed && fallback}>
        {children}
      </HiddenUnder>
    </RevealReadyContext.Provider>
  )
}

interface CoordinatedLoadingGateProps {
  children: ReactNode
}

export function CoordinatedLoadingGate({ children }: CoordinatedLoadingGateProps) {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const contentMounted = useCoordinatedLoading((loading) => loading.contentMounted)

  if (phase === "loading" && !contentMounted) return null

  return <div className={cn("contents", phase === "loading" && HIDDEN_CHILDREN)}>{children}</div>
}

export function MainContentGate({ children }: CoordinatedLoadingGateProps) {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const contentMounted = useCoordinatedLoading((loading) => loading.contentMounted)
  const hasErrors = useCoordinatedLoading((loading) => loading.hasErrors)

  if (!contentMounted && !hasErrors) return <StreamContentSkeleton />

  const hidden = phase !== "ready" && !hasErrors
  return (
    <HiddenUnder hidden={hidden} cover={hidden && phase === "skeleton" && <StreamContentSkeleton />}>
      {children}
    </HiddenUnder>
  )
}
