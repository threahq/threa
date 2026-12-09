import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, act } from "@testing-library/react"
import {
  CoordinatedLoadingProvider,
  MainContentGate,
  RevealParticipant,
  REVEAL_CAP_MS,
  useCoordinatedLoading,
  useRevealReady,
} from "./coordinated-loading-context"
import { QUERY_LOAD_STATE, isQueryLoadStateLoading, type QueryLoadState } from "@/lib/query-load-state"
import { ApiError } from "@/api/client"
import * as syncStatusModule from "@/sync/sync-status"
import * as useCoordinatedStreamQueriesModule from "@/hooks/use-coordinated-stream-queries"
import * as usePreloadImagesModule from "@/hooks/use-preload-images"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as draftStoreModule from "@/stores/draft-store"
import * as draftSyncModule from "@/sync/draft-sync"
import * as loadingComponentsModule from "@/components/loading"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as e2eSessionModule from "@/stores/e2e-session-store"
import { clearStreamNameCache, primeStreamName, streamNameCacheKey } from "@/lib/crypto/stream-name-cache"

type MockQueryResult = {
  status: "pending" | "success" | "error"
  fetchStatus: "idle" | "fetching" | "paused"
  isLoading: boolean
  isError: boolean
  error: Error | null
  data?: { stream?: { id: string } }
}

let mockWorkspaceLoadState: QueryLoadState = QUERY_LOAD_STATE.PENDING
let mockStreamsLoadState: QueryLoadState = QUERY_LOAD_STATE.PENDING
let mockStreamResults: MockQueryResult[] = []
let mockSeedCacheFromIdbResult = false
let mockHasSeededWorkspaceCache = false
let mockWorkspace: { id: string; iconKey?: string | null } | undefined
let mockUsers: Array<{ id: string; avatarUrl: string | null }> = []
let mockStreams: Array<{
  id: string
  lastMessagePreview?: { createdAt: string } | null
  e2eEnabled?: boolean
  sealedNameCiphertext?: string | null
  sealedNameEnvelope?: unknown
}> = []
let mockE2eSessionStatus: e2eSessionModule.E2eSessionStatus = "no-key"
let mockMemberships: Array<{ streamId: string }> = []
let mockDmPeers: Array<{ streamId: string; userId: string }> = []
let mockPersonas: Array<{ id: string }> = []
let mockBots: Array<{ id: string }> = []
let mockUnreadState: { id: string } | undefined
let mockMetadata: { id: string } | undefined
let mockSidebarConfig: { id: string } | undefined
let mockHasSeededDraftCache = false
let mockSyncStatuses = new Map<string, string>()
let mockSyncErrors = new Map<string, { status: number | null; error: Error }>()

function installSpies() {
  vi.spyOn(syncStatusModule, "useSyncStatus").mockImplementation(() => {
    if (mockWorkspaceLoadState === QUERY_LOAD_STATE.PENDING || mockWorkspaceLoadState === QUERY_LOAD_STATE.FETCHING)
      return "syncing"
    if (mockWorkspaceLoadState === QUERY_LOAD_STATE.ERROR) return "error"
    return "synced"
  })
  vi.spyOn(syncStatusModule, "useSyncSnapshot").mockImplementation(() => ({
    statuses: mockSyncStatuses as ReadonlyMap<string, syncStatusModule.SyncStatus>,
    errors: mockSyncErrors as ReadonlyMap<string, syncStatusModule.SyncErrorRecord>,
  }))
  vi.spyOn(useCoordinatedStreamQueriesModule, "useCoordinatedStreamQueries").mockImplementation(
    () =>
      ({
        loadState: mockStreamsLoadState,
        isLoading: isQueryLoadStateLoading(mockStreamsLoadState),
        isError: false,
        errors: [],
        results: mockStreamResults,
      }) as unknown as ReturnType<typeof useCoordinatedStreamQueriesModule.useCoordinatedStreamQueries>
  )
  vi.spyOn(usePreloadImagesModule, "usePreloadImages").mockReturnValue(true)
  vi.spyOn(workspaceStoreModule, "seedCacheFromIdb").mockImplementation(async () => mockSeedCacheFromIdbResult)
  vi.spyOn(workspaceStoreModule, "hasSeededWorkspaceCache").mockImplementation(() => mockHasSeededWorkspaceCache)
  vi.spyOn(workspaceStoreModule, "useWorkspaceFromStore").mockImplementation(
    () => mockWorkspace as ReturnType<typeof workspaceStoreModule.useWorkspaceFromStore>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockImplementation(
    () => mockUsers as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockImplementation(
    () => mockStreams as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreamMemberships").mockImplementation(
    () => mockMemberships as ReturnType<typeof workspaceStoreModule.useWorkspaceStreamMemberships>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockImplementation(
    () => mockDmPeers as ReturnType<typeof workspaceStoreModule.useWorkspaceDmPeers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspacePersonas").mockImplementation(
    () => mockPersonas as ReturnType<typeof workspaceStoreModule.useWorkspacePersonas>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceBots").mockImplementation(
    () => mockBots as ReturnType<typeof workspaceStoreModule.useWorkspaceBots>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceUnreadState").mockImplementation(
    () => mockUnreadState as ReturnType<typeof workspaceStoreModule.useWorkspaceUnreadState>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockImplementation(
    () => mockMetadata as ReturnType<typeof workspaceStoreModule.useWorkspaceMetadata>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceSidebarConfig").mockImplementation(
    () => mockSidebarConfig as ReturnType<typeof workspaceStoreModule.useWorkspaceSidebarConfig>
  )
  vi.spyOn(draftStoreModule, "seedDraftCacheFromIdb").mockImplementation(async () => undefined)
  vi.spyOn(draftStoreModule, "hasSeededDraftCache").mockImplementation(() => mockHasSeededDraftCache)
  // The sealed-name reveal gate reads the current user's session; default to a
  // no-key (non-E2E) workspace so existing cases are unaffected.
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("user_1")
  vi.spyOn(e2eSessionModule, "useE2eSession").mockImplementation(
    () =>
      ({
        status: mockE2eSessionStatus,
        keyId: null,
        publicKey: null,
        privateKey: null,
        deviceTrusted: false,
        error: null,
      }) as e2eSessionModule.E2eSessionState
  )
  vi.spyOn(loadingComponentsModule, "StreamContentSkeleton").mockImplementation(() => (
    <div data-testid="stream-content-skeleton">Stream Content Skeleton</div>
  ))
}

function TestConsumer() {
  const phase = useCoordinatedLoading((loading) => loading.phase)
  const getStreamState = useCoordinatedLoading((loading) => loading.getStreamState)
  const hasErrors = useCoordinatedLoading((loading) => loading.hasErrors)
  const showLoadingIndicator = useCoordinatedLoading((loading) => loading.showLoadingIndicator)
  return (
    <div>
      <span data-testid="phase">{phase}</span>
      <span data-testid="stream-state">{getStreamState("stream_1")}</span>
      <span data-testid="has-errors">{String(hasErrors)}</span>
      <span data-testid="show-loading-indicator">{String(showLoadingIndicator)}</span>
    </div>
  )
}

async function flushEffects() {
  await act(async () => {
    await Promise.resolve()
  })
  // The reveal latches a frame after the last participant change.
  if (vi.isFakeTimers()) {
    act(() => {
      vi.advanceTimersToNextFrame()
    })
  }
}

function makeReadyWorkspaceState() {
  mockWorkspaceLoadState = QUERY_LOAD_STATE.READY
  mockStreamsLoadState = QUERY_LOAD_STATE.READY
  mockSeedCacheFromIdbResult = true
  mockHasSeededWorkspaceCache = true
  mockHasSeededDraftCache = true
  mockWorkspace = { id: "workspace_1" }
  mockUsers = [{ id: "user_1", avatarUrl: null }]
  mockStreams = [{ id: "stream_1" }]
  mockUnreadState = { id: "workspace_1" }
  mockMetadata = { id: "workspace_1" }
  mockSidebarConfig = { id: "workspace_1" }
}

describe("CoordinatedLoadingProvider", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.useFakeTimers()
    mockWorkspaceLoadState = QUERY_LOAD_STATE.PENDING
    mockStreamsLoadState = QUERY_LOAD_STATE.PENDING
    mockStreamResults = []
    mockSeedCacheFromIdbResult = false
    mockHasSeededWorkspaceCache = false
    mockWorkspace = undefined
    mockUsers = []
    mockStreams = []
    mockMemberships = []
    mockDmPeers = []
    mockPersonas = []
    mockBots = []
    mockUnreadState = undefined
    mockMetadata = undefined
    mockSidebarConfig = undefined
    mockHasSeededDraftCache = false
    mockSyncStatuses = new Map()
    mockSyncErrors = new Map()
    mockE2eSessionStatus = "no-key"
    clearStreamNameCache()
    installSpies()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
    clearStreamNameCache()
  })

  it("reports loading initially while initial data is unresolved", async () => {
    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("loading")
  })

  it("holds the skeleton until ready instead of blanking when loading finishes first", async () => {
    // Flicker regression: online, the network query can flip `isLoading` false a
    // beat before the cached reveal settles `isReady`. The old gate reset the
    // skeleton on that transition, producing skeleton → blank → content. The
    // skeleton must stay up until the content is actually ready.
    mockHasSeededWorkspaceCache = true
    mockWorkspace = { id: "workspace_1" }
    mockUsers = [{ id: "user_1", avatarUrl: "https://cdn.example/avatar.png" }]
    mockStreams = [{ id: "stream_1" }]
    mockUnreadState = { id: "workspace_1" }
    mockMetadata = { id: "workspace_1" }
    mockSidebarConfig = { id: "workspace_1" }
    mockStreamsLoadState = QUERY_LOAD_STATE.READY
    // Not primed from a prior session and avatars still preloading, so the
    // reveal can't settle yet (revealReady stays false).
    mockSeedCacheFromIdbResult = false
    const preloadSpy = vi.spyOn(usePreloadImagesModule, "usePreloadImages").mockReturnValue(false)
    // Drafts still loading keeps the initial load going so the skeleton arms.
    mockHasSeededDraftCache = false

    const { rerender } = render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(screen.getByTestId("phase").textContent).toBe("skeleton")

    // Loading finishes (drafts seeded) but the reveal still can't settle
    // (avatars not preloaded, cache not primed) — phase must hold on skeleton,
    // never regress to the blank "loading" phase.
    mockHasSeededDraftCache = true
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )
    await flushEffects()
    expect(screen.getByTestId("phase").textContent).toBe("skeleton")

    // Once the reveal can settle, it goes straight to content.
    preloadSpy.mockReturnValue(true)
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )
    await flushEffects()
    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("is ready when IDB is primed and stream record exists (no per-stream cache needed)", async () => {
    mockSeedCacheFromIdbResult = true
    mockHasSeededWorkspaceCache = true
    mockHasSeededDraftCache = true
    mockWorkspace = { id: "workspace_1" }
    mockUsers = [{ id: "user_1", avatarUrl: null }]
    mockStreams = [{ id: "stream_1" }]
    mockUnreadState = { id: "workspace_1" }
    mockMetadata = { id: "workspace_1" }
    mockSidebarConfig = { id: "workspace_1" }

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    // IDB primed + stream record exists = ready (useLiveQuery serves events from IDB)
    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("waits for workspace metadata before becoming ready", async () => {
    makeReadyWorkspaceState()
    mockMetadata = undefined
    mockSeedCacheFromIdbResult = true

    const { rerender } = render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("loading")

    mockMetadata = { id: "workspace_1" }
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("waits for the sidebar config before becoming ready (no default-layout flash)", async () => {
    // Regression: the sidebar renders its DEFAULT layout when no config is
    // resolved, so revealing before the persisted config loaded flashed the
    // default sections for a frame before popping to the user's real layout.
    makeReadyWorkspaceState()
    mockSidebarConfig = undefined
    mockSeedCacheFromIdbResult = true

    const { rerender } = render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("loading")

    mockSidebarConfig = { id: "workspace_1" }
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("trusts IDB when primed — does not wait for bootstrap even with stale preview", async () => {
    makeReadyWorkspaceState()
    mockSeedCacheFromIdbResult = true
    mockStreams = [
      {
        id: "stream_1",
        lastMessagePreview: { createdAt: "2026-03-01T10:01:00Z" },
      },
    ]

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    // IDB is the source of truth — useLiveQuery serves events directly.
    // No need to wait for bootstrap to confirm preview alignment.
    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("holds content until custom emoji images settle, even with a primed cache", async () => {
    makeReadyWorkspaceState()
    mockSeedCacheFromIdbResult = true
    const emojiUrl = "/api/workspaces/workspace_1/emojis/custom/emoji_1.webp"
    mockMetadata = { id: "workspace_1", emojis: [{ shortcode: "party", emoji: "", imageUrl: emojiUrl }] } as {
      id: string
    }
    let emojiSettled = false
    vi.spyOn(usePreloadImagesModule, "usePreloadImages").mockImplementation(
      (urls) => emojiSettled || !urls.includes(emojiUrl)
    )

    const { rerender } = render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )
    await flushEffects()
    expect(screen.getByTestId("phase").textContent).not.toBe("ready")

    emojiSettled = true
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )
    await flushEffects()
    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  /** The reveal phase before any icon decodes, once only the workspace's own icon has, and once the partner's has too. */
  async function revealPhasesAsIconsDecode(primed: boolean) {
    makeReadyWorkspaceState()
    mockSeedCacheFromIdbResult = primed
    mockWorkspace = { id: "workspace_1", iconKey: "avatars/workspace_1/workspace/100" }
    mockMetadata = {
      id: "workspace_1",
      otherWorkspaces: [
        { id: "ws_partner", name: "Partner", iconKey: "avatars/ws_partner/workspace/200" },
        { id: "ws_plain", name: "Plain", iconKey: null },
      ],
    } as typeof mockMetadata
    const decoded = new Set<string>()
    vi.spyOn(usePreloadImagesModule, "usePreloadImages").mockImplementation((urls) =>
      urls.every((url) => decoded.has(url))
    )
    const tree = () => (
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    const { rerender } = render(tree())
    await flushEffects()
    const beforeIcons = screen.getByTestId("phase").textContent

    decoded.add("/api/workspaces/workspace_1/icon/100.64.webp")
    decoded.add("/api/workspaces/workspace_1/icon/100.256.webp")
    rerender(tree())
    await flushEffects()
    const ownIconOnly = screen.getByTestId("phase").textContent

    decoded.add("/api/workspaces/ws_partner/icon/200.64.webp")
    rerender(tree())
    await flushEffects()

    return { beforeIcons, ownIconOnly, afterAll: screen.getByTestId("phase").textContent }
  }

  it("should hold the reveal until the workspace's own icon and a persisted partner's icon have loaded when nothing is cached", async () => {
    expect(await revealPhasesAsIconsDecode(false)).toEqual({
      beforeIcons: "loading",
      ownIconOnly: "loading",
      afterAll: "ready",
    })
  })

  it("shows the delayed topbar indicator while reconnect sync is in progress after initial load", async () => {
    makeReadyWorkspaceState()

    const { rerender } = render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()
    expect(screen.getByTestId("show-loading-indicator").textContent).toBe("false")

    mockSyncStatuses = new Map([["workspace:workspace_1", "syncing"]])
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await act(async () => {
      vi.advanceTimersByTime(300)
      await Promise.resolve()
    })

    expect(screen.getByTestId("show-loading-indicator").textContent).toBe("true")
  })

  it("surfaces reconnect stream errors from sync status even when the query cache is still populated", async () => {
    makeReadyWorkspaceState()
    mockSyncErrors = new Map([
      [
        "stream:stream_1",
        {
          status: 404,
          error: new ApiError(404, "NOT_FOUND", "Not found"),
        },
      ],
    ])

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("stream-state").textContent).toBe("error")
    expect(screen.getByTestId("has-errors").textContent).toBe("true")
  })

  it("suppresses recoverable stream bootstrap errors when the cached stream is usable", async () => {
    makeReadyWorkspaceState()
    mockStreamResults = [
      {
        status: "error",
        fetchStatus: "idle",
        isLoading: false,
        isError: true,
        error: new ApiError(429, "RATE_LIMITED", "Too many requests"),
      },
    ]
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("ready")
    expect(screen.getByTestId("stream-state").textContent).toBe("idle")
    expect(screen.getByTestId("has-errors").textContent).toBe("false")
    warnSpy.mockRestore()
  })

  it("holds the reveal until an OPEN sealed stream's own name decrypts, then reveals", async () => {
    // The scoped wait is kept where it's legitimate: when the stream being opened
    // is itself sealed, hold briefly so its header paints the real name rather than
    // flashing the placeholder. Only its ONE name is awaited, never the workspace's.
    makeReadyWorkspaceState()
    mockSeedCacheFromIdbResult = true
    mockE2eSessionStatus = "unlocked"
    mockStreams = [{ id: "stream_1", e2eEnabled: true, sealedNameCiphertext: "ct_1", sealedNameEnvelope: { v: 1 } }]

    const { rerender } = render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    // The open stream is sealed and its name hasn't decrypted → hold.
    expect(screen.getByTestId("phase").textContent).not.toBe("ready")

    // Its name lands (seeded into the shared cache) → reveal.
    act(() => {
      primeStreamName(streamNameCacheKey("workspace_1", "stream_1", "ct_1"), "Quarterly Plan")
    })
    rerender(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )
    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("does not wait on an open sealed stream while the session is locked (reveals with the placeholder)", async () => {
    makeReadyWorkspaceState()
    mockSeedCacheFromIdbResult = true
    mockE2eSessionStatus = "locked"
    // A sealed name that can never decrypt while locked must not deadlock the reveal.
    mockStreams = [{ id: "stream_1", e2eEnabled: true, sealedNameCiphertext: "ct_1", sealedNameEnvelope: { v: 1 } }]

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("should reveal an open plaintext stream without waiting when an unopened stream's sealed name is still pending", async () => {
    makeReadyWorkspaceState()
    mockE2eSessionStatus = "unlocked"
    mockStreams = [
      { id: "stream_1" },
      { id: "stream_sealed", e2eEnabled: true, sealedNameCiphertext: "ct_sealed", sealedNameEnvelope: { v: 1 } },
    ]

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )

    await flushEffects()

    expect(screen.getByTestId("phase").textContent).toBe("ready")
  })

  it("should seed the draft cache only after staged drafts are reconciled when the provider mounts", async () => {
    makeReadyWorkspaceState()
    const calls: string[] = []
    let finishReconcile: () => void = () => {}
    vi.spyOn(draftSyncModule, "reconcileStagedDrafts").mockImplementation(async () => {
      calls.push("reconcile:start")
      await new Promise<void>((resolve) => (finishReconcile = resolve))
      calls.push("reconcile:end")
    })
    vi.spyOn(draftStoreModule, "seedDraftCacheFromIdb").mockImplementation(async () => {
      calls.push("seed")
    })

    render(
      <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
        <TestConsumer />
      </CoordinatedLoadingProvider>
    )
    await flushEffects()
    await act(async () => {
      finishReconcile()
      await Promise.resolve()
    })
    await flushEffects()

    expect(calls).toEqual(["reconcile:start", "reconcile:end", "seed"])
  })
})

function PaneContent({ id, ready }: { id: string; ready: boolean }) {
  useRevealReady(ready)
  return <div data-testid={id}>{id}</div>
}

function RevealHarness({ ready, covered = false }: { ready: boolean; covered?: boolean }) {
  return (
    <CoordinatedLoadingProvider workspaceId="workspace_1" streamIds={["stream_1"]}>
      <TestConsumer />
      <MainContentGate>
        <RevealParticipant label="stream_1" covered={false}>
          <PaneContent id="main" ready />
        </RevealParticipant>
        <RevealParticipant label="stream_2" covered={covered}>
          <PaneContent id="beside" ready={ready} />
        </RevealParticipant>
      </MainContentGate>
    </CoordinatedLoadingProvider>
  )
}

const isHidden = (testId: string) => !!screen.getByTestId(testId).parentElement?.classList.contains("[&>*]:opacity-0")

describe("first reveal", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.useFakeTimers()
    mockStreamResults = []
    mockMemberships = []
    mockDmPeers = []
    mockPersonas = []
    mockBots = []
    mockSyncStatuses = new Map()
    mockSyncErrors = new Map()
    mockE2eSessionStatus = "no-key"
    makeReadyWorkspaceState()
    installSpies()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it("should mount every pane hidden and reveal them together when the last one reports ready", async () => {
    const { rerender } = render(<RevealHarness ready={false} />)
    await flushEffects()

    expect({
      phase: screen.getByTestId("phase").textContent,
      main: isHidden("main"),
      beside: isHidden("beside"),
    }).toEqual({ phase: "loading", main: true, beside: true })

    rerender(<RevealHarness ready />)
    await flushEffects()

    expect({
      phase: screen.getByTestId("phase").textContent,
      main: isHidden("main"),
      beside: isHidden("beside"),
    }).toEqual({ phase: "ready", main: false, beside: false })
  })

  it("should reveal at the cap without a pane that never reports, naming it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    render(<RevealHarness ready={false} />)
    await flushEffects()

    act(() => {
      vi.advanceTimersByTime(REVEAL_CAP_MS)
    })

    expect(screen.getByTestId("phase").textContent).toBe("ready")
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Revealing without stream_2"))
  })
})
