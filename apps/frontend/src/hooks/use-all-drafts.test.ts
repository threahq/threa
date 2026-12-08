import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import { DEFAULT_SIDEBAR_CONFIG, type JSONContent, type Stream, type WorkspaceBootstrap } from "@threahq/types"
import { db, type CachedDraft } from "@/db"
import { applyWorkspaceBootstrap } from "@/sync/workspace-sync"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { resetDraftContextCache } from "./use-board-draft-context"
import { seedDecryption, clearDecryptCache } from "@/lib/crypto/decrypt-cache"
import * as syncEngineModule from "@/sync/sync-engine"
import * as currentUserHook from "./use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"
import { asideDraftScope } from "@/lib/drafts/aside-scope"
import {
  streamIdsWithLoadedDraft,
  useAllDrafts,
  useDraftSummary,
  type DraftType,
  type UnifiedDraft,
} from "./use-all-drafts"

const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }
const UNLOCKED_SESSION = {
  status: "unlocked",
  keyId: "ek_1",
  publicKey: null,
  privateKey: {} as CryptoKey,
  deviceTrusted: true,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

const workspaceId = "ws_1"

const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
})

function syncedDraft(overrides: Partial<CachedDraft> = {}): CachedDraft {
  return {
    id: "draft_s1",
    workspaceId,
    scope: "stream:stream_1",
    contentJson: makeDoc("a synced draft"),
    attachments: [],
    clientUpdatedAt: 1000,
    // Confirmed by the server at least once, so a local delete must mirror up.
    baseVersion: 2,
    ...overrides,
  }
}

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  return { wrapper }
}

async function pendingDeleteIds(): Promise<string[]> {
  const ops = await db.pendingOperations.where("type").equals("delete_draft").toArray()
  return ops.map((op) => op.payload.draftId as string)
}

function seedStream(overrides: { id: string } & Partial<Record<string, unknown>>): Promise<unknown> {
  return db.streams.put({
    workspaceId,
    type: "channel",
    visibility: "private",
    rootStreamId: null,
    archivedAt: null,
    ...overrides,
  } as never)
}

function seedMessageEvent(messageId: string, streamId: string, seq: number): Promise<unknown> {
  return db.events.put({
    id: `evt_${messageId}`,
    workspaceId,
    streamId,
    sequence: String(seq),
    _sequenceNum: seq,
    eventType: "message_created",
    payload: { messageId, contentMarkdown: "x", reactions: {} },
    actorId: "usr_1",
    actorType: "user",
    createdAt: new Date(seq).toISOString(),
    _cachedAt: seq,
  } as never)
}

function makeArchivedRoot(id: string): Stream {
  return {
    id,
    workspaceId,
    type: "channel",
    displayName: `Archived ${id}`,
    slug: id,
    description: null,
    visibility: "public",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    archivedAt: "2026-01-01T00:00:00Z",
  }
}

function makeReloadBootstrap(archivedStreams: Stream[], streams: Stream[] = []): WorkspaceBootstrap {
  return {
    workspace: {
      id: workspaceId,
      name: "Test",
      slug: "test",
      createdBy: "user_1",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    users: [],
    // Active-only, exactly as the backend now ships it — the archived root is
    // absent here and rides in `archivedStreams`.
    streams: streams.map((s) => ({ ...s, lastMessagePreview: null })),
    archivedStreams,
    streamMemberships: [],
    dmPeers: [],
    personas: [],
    bots: [],
    labels: [],
    labelAssignments: [],
    emojis: [],
    emojiWeights: {},
    commands: [],
    unreadCounts: {},
    mentionCounts: {},
    activityCounts: {},
    unreadActivityCount: 0,
    mutedStreamIds: [],
    featureFlags: { workspace: {}, user: {} },
    sidebarConfig: DEFAULT_SIDEBAR_CONFIG,
    userPreferences: {
      workspaceId,
      userId: "user_1",
      theme: "system",
      messageSendMode: "enter",
      messageDisplay: "default",
      accessibility: { fontSize: "medium", fontFamily: "default", reducedMotion: false, highContrast: false },
      keyboardShortcuts: {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  } as unknown as WorkspaceBootstrap
}

beforeEach(async () => {
  vi.restoreAllMocks()
  resetDraftStoreCache()
  // The board/thread reads retain their last resolved value across mounts, so a
  // later test would otherwise read the previous one's conversations.
  resetDraftContextCache()
  await db.drafts.clear()
  await db.composerLoaded.clear()
  await db.pendingOperations.clear()
  await db.draftScratchpads.clear()
  await db.conversations.clear()
  await db.streams.clear()
  await db.events.clear()
  // The drafts explorer now decrypts E2E previews via the shared cache, which
  // reads the viewer id + session; default them to "no viewer / locked" so these
  // plaintext-draft tests run without an AuthProvider (INV-48 namespace spyOn).
  vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
  vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue({
    status: "locked",
    keyId: null,
    publicKey: null,
    privateKey: null,
    deviceTrusted: false,
    error: null,
  } as ReturnType<typeof e2eSessionStore.useE2eSession>)
})

describe("useAllDrafts board-composer drafts", () => {
  async function seedConversation(
    conversationId: string,
    streamId: string,
    topicSummary: string | null,
    extra: { parentConversationId?: string; messageIds?: string[] } = {}
  ) {
    await db.conversations.put({
      id: conversationId,
      workspaceId,
      _lastActivityMs: 1,
      _cachedAt: 1,
      conversation: { id: conversationId, streamId, topicSummary, ...extra },
    } as unknown as Parameters<typeof db.conversations.put>[0])
  }

  it("never lists an aside's drafts — they are private to the aside (INV-62's draft twin)", async () => {
    await seedConversation("conv_private", "stream_9", "GPU budget")
    await db.drafts.bulkAdd([
      syncedDraft({ id: "draft_aside", scope: asideDraftScope("stream_aside", "draft_aside") }),
      syncedDraft({ id: "draft_board", scope: "board:reply:conv_private" }),
    ])

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await waitFor(() => expect(result.current.drafts).toHaveLength(1))
    expect(result.current.drafts.map((draft) => draft.id)).toEqual(["draft_board"])
  })

  it("lists a stashed board reply with a panel deep link that carries the stash restore", async () => {
    await seedConversation("conv_1", "stream_9", "GPU budget")
    await db.drafts.add(syncedDraft({ id: "draft_b1", scope: "board:reply:conv_1" }))

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await waitFor(() => expect(result.current.drafts).toHaveLength(1))
    expect(result.current.drafts[0]).toMatchObject({
      id: "draft_b1",
      displayName: "Reply in GPU budget",
      streamId: "stream_9",
      isStashed: true,
      href: `/w/${workspaceId}/s/stream_9?panel=conv:conv_1&stash=draft_b1`,
    })
  })

  it("deep-links a branch reply to its PARENT conversation's panel with the stash restore", async () => {
    // Parenthood is structural: the branch's anchor thread forks off a message
    // that is a member of the parent conversation (no parentConversationId).
    await seedConversation("conv_parent", "stream_9", "GPU budget", { messageIds: ["msg_fork_b"] })
    await seedConversation("conv_branch", "stream_thread_1", "Sub topic")
    await db.streams.put({
      id: "stream_thread_1",
      workspaceId,
      type: "thread",
      parentStreamId: "stream_9",
      parentAnchorId: "msg_fork_b",
    } as unknown as Parameters<typeof db.streams.put>[0])
    await db.drafts.add(syncedDraft({ id: "draft_b6", scope: "board:branch-reply:conv_branch" }))

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await waitFor(() =>
      expect(result.current.drafts[0]).toMatchObject({
        id: "draft_b6",
        displayName: "Reply in Sub topic",
        href: `/w/${workspaceId}/s/stream_9?panel=conv:conv_parent&stash=draft_b6`,
      })
    )
  })
})

describe("useAllDrafts loading gate", () => {
  it("reports isLoading until the caches the archived filter reads have landed", async () => {
    // The filter can only HIDE once it knows each draft's host: before the
    // workspace/board caches land, "no archived host" and "host unknown" look
    // identical, so a cold load painted every row and then retracted it.
    await seedStream({ id: "stream_arch_gate", archivedAt: "2026-01-01T00:00:00Z" })
    await seedMessageEvent("msg_gate", "stream_live_gate", 5)
    await db.drafts.bulkAdd([
      syncedDraft({ id: "draft_gate", scope: "stream:stream_arch_gate" }),
      // A thread scope too: its host resolves through a second async read, so a
      // gate that forgot it would report ready before that read landed.
      syncedDraft({ id: "draft_gate_thread", scope: "thread:msg_gate", clientUpdatedAt: 900 }),
    ])

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => ({ summary: useDraftSummary(workspaceId), all: useAllDrafts(workspaceId) }), {
      wrapper,
    })

    // Both surfaces read one gate, so they become authoritative together —
    // publishing a count while the list still holds is the disagreement.
    expect(result.current.summary.isLoading).toBe(result.current.all.isLoading)

    await act(async () => {
      const liveHost: Stream = { ...makeArchivedRoot("stream_live_gate"), archivedAt: null }
      await applyWorkspaceBootstrap(
        workspaceId,
        makeReloadBootstrap([makeArchivedRoot("stream_arch_gate")], [liveHost]),
        1
      )
      await seedDraftCacheFromIdb(workspaceId)
    })

    // Settles — a gate that reads unsubscribed module state can latch true and
    // leave the page on "Loading..." forever.
    await waitFor(() => expect(result.current.all.isLoading).toBe(false))
    expect(result.current.summary.isLoading).toBe(false)
    // The archived-host row is gone; the thread row on a live host stays.
    expect(result.current.all.drafts.map((d) => d.id)).toEqual(["draft_gate_thread"])
    expect(result.current.summary.draftCount).toBe(1)
  })
})

describe("useAllDrafts deleteDraft", () => {
  it("kicks the operation queue so a Drafts-view delete propagates to other devices", async () => {
    const kickOperationQueue = vi.fn()
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue({
      kickOperationQueue,
    } as unknown as syncEngineModule.SyncEngine)

    // A synced stash draft (not the loaded one — no composerLoaded pointer).
    await db.drafts.add(syncedDraft({ id: "draft_s1" }))

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await act(async () => {
      await result.current.deleteDraft("draft_s1")
    })

    // Local row gone, a CAS-safe server delete queued, AND the queue kicked so
    // the delete drains now instead of waiting for the next reconnect (without
    // the kick the row survives server-side and every other device keeps it).
    expect(await db.drafts.get("draft_s1")).toBeUndefined()
    expect(await pendingDeleteIds()).toContain("draft_s1")
    expect(kickOperationQueue).toHaveBeenCalled()
  })
})

describe("useAllDrafts E2E drafts", () => {
  it("lists a sealed draft with its decrypted preview instead of dropping it", async () => {
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue("user_1")
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(UNLOCKED_SESSION)
    clearDecryptCache()

    // A sealed draft at rest: ciphertext only, the empty placeholder as contentJson.
    await db.drafts.add({
      id: "draft_e2e",
      workspaceId,
      scope: "stream:stream_enc",
      contentJson: EMPTY_DOC,
      attachments: [],
      ciphertext: "ct_sealed",
      envelope: { v: 2 },
      e2eVersion: 2,
      baseVersion: 1,
      clientUpdatedAt: 2000,
    })
    // The viewer already holds the plaintext in the shared cache (seeded by the
    // authoring device's save, or a prior decrypt-on-read).
    seedDecryption("draft_e2e", { contentMarkdown: "secret body", contentJson: makeDoc("secret body") })

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await waitFor(() => expect(result.current.drafts.some((d) => d.id === "draft_e2e")).toBe(true))
    const row = result.current.drafts.find((d) => d.id === "draft_e2e")!
    // The encrypted draft shows up (not filtered out for an empty contentJson),
    // and its preview is the decrypted body — never the ciphertext or a blank.
    expect(row.preview).toBe("secret body")
    expect(row.isStashed).toBe(true)
  })

  it("shows an 'Encrypted draft' placeholder (not a blank row) while the session is locked", async () => {
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue("user_1")
    // Default locked session from beforeEach stands.
    clearDecryptCache()
    await db.drafts.add({
      id: "draft_locked",
      workspaceId,
      scope: "stream:stream_enc",
      contentJson: EMPTY_DOC,
      attachments: [],
      ciphertext: "ct_sealed",
      envelope: { v: 2 },
      e2eVersion: 2,
      baseVersion: 1,
      clientUpdatedAt: 2000,
    })

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await waitFor(() => expect(result.current.drafts.some((d) => d.id === "draft_locked")).toBe(true))
    expect(result.current.drafts.find((d) => d.id === "draft_locked")!.preview).toBe("Encrypted draft")
  })
})

describe("useAllDrafts archived streams", () => {
  it("hides a draft whose stream is archived and keeps one whose stream is active", async () => {
    await seedStream({ id: "stream_active" })
    await seedStream({ id: "stream_archived", archivedAt: "2026-01-01T00:00:00Z" })
    await db.drafts.bulkAdd([
      syncedDraft({ id: "draft_active", scope: "stream:stream_active", contentJson: makeDoc("keep me") }),
      syncedDraft({ id: "draft_archived", scope: "stream:stream_archived", contentJson: makeDoc("hide me") }),
    ])

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    await waitFor(() => expect(result.current.drafts.map((d) => d.id)).toEqual(["draft_active"]))
  })

  it("hides a thread-reply draft whose root stream is archived, at any nesting depth", async () => {
    // root (archived) -> mid thread -> deep thread. The reply draft targets a
    // message inside the deepest thread; archival is marked only on the root.
    await seedStream({ id: "stream_root", archivedAt: "2026-01-01T00:00:00Z" })
    await seedStream({ id: "stream_mid", type: "thread", rootStreamId: "stream_root" })
    await seedStream({ id: "stream_deep", type: "thread", rootStreamId: "stream_root" })
    await seedMessageEvent("msg_deep", "stream_deep", 1)
    await db.drafts.add(syncedDraft({ id: "draft_thread", scope: "thread:msg_deep", contentJson: makeDoc("reply") }))

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => useAllDrafts(workspaceId), { wrapper })

    // The gated events query resolves the reply's parent stream; once it does,
    // the thread draft is hidden because its root (`stream_root`) is archived.
    await waitFor(() => expect(result.current.drafts).toHaveLength(0))
  })
})

describe("useAllDrafts archived-root persistence across reload (the whole-feature regression)", () => {
  it("hides a thread draft whose host arrives only via bootstrap.archivedStreams", async () => {
    const archivedRoot = makeArchivedRoot("stream_arch_reload")
    const activeRoot: Stream = { ...makeArchivedRoot("stream_active_reload"), archivedAt: null }

    // A thread-reply draft to a message in the archived root, plus an active
    // control draft. The control anchors the settle: the assertion only holds
    // once the hook has resolved (control present) AND the archived-root draft
    // is excluded — so it can't pass trivially on the empty loading state.
    await seedMessageEvent("msg_parent", "stream_arch_reload", 1)
    await db.drafts.bulkAdd([
      syncedDraft({ id: "draft_reload", scope: "thread:msg_parent", contentJson: makeDoc("reply") }),
      syncedDraft({ id: "draft_control", scope: "stream:stream_active_reload", contentJson: makeDoc("keep") }),
    ])

    // Reload: stream rows land in IDB ONLY through the bootstrap apply. Without
    // deliverables 1+2 the archived root is swept (or never written), so
    // isStreamArchived resolves false and the archived draft wrongly reappears.
    await applyWorkspaceBootstrap(workspaceId, makeReloadBootstrap([archivedRoot], [activeRoot]), Date.now())

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => ({ summary: useDraftSummary(workspaceId), all: useAllDrafts(workspaceId) }), {
      wrapper,
    })

    await waitFor(() => {
      expect(result.current.all.drafts.map((d) => d.id)).toEqual(["draft_control"])
      expect(result.current.summary.draftCount).toBe(1)
    })
  })
})

describe("streamIdsWithLoadedDraft", () => {
  function unifiedDraft(overrides: Partial<UnifiedDraft> = {}): UnifiedDraft {
    return {
      id: "draft_1",
      putAway: false,
      type: "channel" as DraftType,
      streamId: "stream_1",
      displayName: "General",
      preview: "hello",
      contentMarkdown: "hello",
      contentStatus: "ready" as const,
      attachmentCount: 0,
      updatedAt: 1000,
      href: "/w/ws_1/s/stream_1",
      groupLabel: "General",
      isStashed: false,
      ...overrides,
    }
  }

  it("includes streams with a loaded draft but excludes stashed ones", () => {
    const ids = streamIdsWithLoadedDraft([
      unifiedDraft({ id: "draft_loaded", streamId: "stream_loaded", isStashed: false }),
      unifiedDraft({ id: "draft_stashed", streamId: "stream_stashed", isStashed: true }),
    ])
    expect(ids).toEqual(new Set(["stream_loaded"]))
  })
})

describe("useDraftSummary", () => {
  it("counts unsent drafts and flags loaded-draft streams without building the explorer model", async () => {
    // A loaded (pointed) stream draft, a stashed stream draft, a thread draft,
    // and an empty draft that should be dropped.
    await db.drafts.bulkAdd([
      syncedDraft({ id: "draft_loaded", scope: "stream:stream_1", contentJson: makeDoc("loaded") }),
      syncedDraft({ id: "draft_stashed", scope: "stream:stream_2", contentJson: makeDoc("stashed") }),
      syncedDraft({ id: "draft_thread", scope: "thread:msg_1", contentJson: makeDoc("reply") }),
      syncedDraft({ id: "draft_empty", scope: "stream:stream_3", contentJson: EMPTY_DOC }),
    ])
    await db.composerLoaded.put({ scope: "stream:stream_1", workspaceId, draftId: "draft_loaded" })

    const { wrapper } = createWrapper()
    const { result } = renderHook(() => ({ summary: useDraftSummary(workspaceId), all: useAllDrafts(workspaceId) }), {
      wrapper,
    })

    await waitFor(() => expect(result.current.all.drafts.length).toBe(3))

    // Empty draft dropped; loaded/stashed/thread counted; only the loaded
    // non-thread stream surfaces as a draft hint.
    expect(result.current.summary.draftCount).toBe(3)
    expect(result.current.summary.loadedDraftStreamIdSignature).toBe("stream_1")

    // Drift guard: the lightweight summary must agree with the full explorer
    // model it replaces in the sidebar.
    expect(result.current.summary.draftCount).toBe(result.current.all.drafts.length)
    const expectedSignature = [...streamIdsWithLoadedDraft(result.current.all.drafts)].sort().join(",")
    expect(result.current.summary.loadedDraftStreamIdSignature).toBe(expectedSignature)
  })
})
