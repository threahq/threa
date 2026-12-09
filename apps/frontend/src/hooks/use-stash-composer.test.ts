import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { createElement, type ReactNode } from "react"
import type { JSONContent } from "@threahq/types"
import { db, type CachedDraft } from "@/db"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { useDraftComposer } from "./use-draft-composer"
import { toast } from "sonner"
import { RESTORE_REFUSAL_MESSAGE } from "@/lib/drafts/restore-refusal"
import { planDraftRestore, useStashComposer } from "./use-stash-composer"
import { upsertLoadedDraft, stashLoadedDraft } from "./use-draft-message"
import { clearComposerTarget } from "./use-composer-target"
import * as draftMessageModule from "./use-draft-message"
import * as currentUserHook from "./use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"

const LOCKED_SESSION = {
  status: "locked",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

const workspaceId = "ws_123"
const streamId = "stream_456"
const draftKey = `stream:${streamId}`

const BIG_BODY: JSONContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "First paragraph of a long note." }] },
    { type: "paragraph", content: [{ type: "text", text: "Second paragraph with more detail." }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Here is the screenshot " },
        {
          type: "attachmentReference",
          attrs: {
            id: "attach_big",
            filename: "pasted-image-1.png",
            mimeType: "image/png",
            sizeBytes: 380784,
            status: "uploaded",
            imageIndex: 1,
            error: null,
          },
        },
      ],
    },
    { type: "paragraph", content: [{ type: "text", text: "Closing thoughts." }] },
  ],
}
const BIG_ATTACHMENT = { id: "attach_big", filename: "pasted-image-1.png", mimeType: "image/png", sizeBytes: 380784 }
const AMBIENT_BODY: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "ambient draft" }] }],
}

function wrapper({ children }: { children: ReactNode }) {
  return createElement(MemoryRouter, { initialEntries: ["/"] }, children)
}

function useRestoreHarness(key: string = draftKey, scopeId: string = streamId) {
  const composer = useDraftComposer({ workspaceId, draftKey: key, scopeId })
  const stash = useStashComposer(composer, workspaceId, key)
  return { composer, stash }
}

describe("stash restore — no-limbo invariant (real data layer)", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function seedStashAndAmbient(): Promise<{ bigId: string; ambientId: string }> {
    const big = await upsertLoadedDraft(workspaceId, draftKey, {
      contentJson: BIG_BODY,
      attachments: [BIG_ATTACHMENT],
    })
    await stashLoadedDraft(workspaceId, draftKey)
    const ambient = await upsertLoadedDraft(workspaceId, draftKey, { contentJson: AMBIENT_BODY, attachments: [] })
    await seedDraftCacheFromIdb(workspaceId)
    return { bigId: big.id, ambientId: ambient.id }
  }

  it("restores the big draft's body into the composer AND keeps the row recoverable", async () => {
    const { bigId, ambientId } = await seedStashAndAmbient()

    const { result } = renderHook(() => useRestoreHarness(), { wrapper })

    await waitFor(() => expect(result.current.composer.content).toEqual(AMBIENT_BODY))

    await act(async () => {
      await result.current.stash.handleRestoreStashed(bigId)
    })

    await waitFor(() => expect(result.current.composer.content).toEqual(BIG_BODY))
    await waitFor(() => expect(result.current.composer.pendingAttachments.map((a) => a.id)).toContain("attach_big"))
    expect(await db.drafts.get(bigId)).toBeDefined()
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(bigId)
    await waitFor(() => expect(result.current.stash.drafts.some((d) => d.id === ambientId)).toBe(true))
  })

  it("does not detach a loaded draft when the live payload cannot be persisted", async () => {
    const { ambientId } = await seedStashAndAmbient()
    const detachSpy = vi.spyOn(draftMessageModule, "stashLoadedDraft")

    function useFailedFlushHarness() {
      const composer = useDraftComposer({ workspaceId, draftKey, scopeId: streamId })
      const wrapped = { ...composer, flushDraftWithResult: async () => false }
      const stash = useStashComposer(wrapped as never, workspaceId, draftKey)
      return { composer, stash }
    }

    const { result } = renderHook(() => useFailedFlushHarness(), { wrapper })
    await waitFor(() => expect(result.current.composer.content).toEqual(AMBIENT_BODY))

    await act(async () => {
      expect(await result.current.stash.handleStashBeforeReplace(BIG_BODY)).toBe(false)
    })

    expect(detachSpy).not.toHaveBeenCalled()
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(ambientId)
    expect(result.current.composer.content).toEqual(AMBIENT_BODY)
  })

  it("?stash= auto-restore is consumed only by the host whose scope owns the row", async () => {
    const { bigId } = await seedStashAndAmbient()
    const foreignKey = "board:reply:conv_1"

    function urlWrapper({ children }: { children: ReactNode }) {
      return createElement(MemoryRouter, { initialEntries: [`/?stash=${bigId}`] }, children)
    }

    const foreign = renderHook(() => useRestoreHarness(foreignKey, foreignKey), { wrapper: urlWrapper })
    await waitFor(() => expect(foreign.result.current.composer.isLoaded).toBe(true))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect((await db.composerLoaded.get([workspaceId, foreignKey]))?.draftId).not.toBe(bigId)
    foreign.unmount()

    renderHook(() => useRestoreHarness(), { wrapper: urlWrapper })
    await waitFor(async () => expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(bigId))
  })

  it("should keep ?stash= and toast the refusal when the deep-linked restore is refused", async () => {
    const { bigId } = await seedStashAndAmbient()
    vi.spyOn(draftMessageModule, "restoreStashedDraftToComposer").mockResolvedValue(false)
    const toastError = vi.spyOn(toast, "error").mockImplementation(() => "")

    function urlWrapper({ children }: { children: ReactNode }) {
      return createElement(MemoryRouter, { initialEntries: [`/?stash=${bigId}`] }, children)
    }

    const { result } = renderHook(() => ({ harness: useRestoreHarness(), location: useLocation() }), {
      wrapper: urlWrapper,
    })
    await waitFor(() => expect(toastError).toHaveBeenCalled())
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    expect({ search: result.current.location.search, toasts: toastError.mock.calls }).toEqual({
      search: `?stash=${bigId}`,
      toasts: [[RESTORE_REFUSAL_MESSAGE.missing]],
    })
  })

  it("restores exactly once when two composers are mounted on the same scope", async () => {
    const { bigId, ambientId } = await seedStashAndAmbient()

    function urlWrapper({ children }: { children: ReactNode }) {
      return createElement(MemoryRouter, { initialEntries: [`/?stash=${bigId}`] }, children)
    }

    const restoreSpy = vi.spyOn(draftMessageModule, "restoreStashedDraftToComposer")
    const { result } = renderHook(() => ({ first: useRestoreHarness(), second: useRestoreHarness() }), {
      wrapper: urlWrapper,
    })
    await waitFor(() => expect(result.current.first.composer.isLoaded).toBe(true))
    await waitFor(() => expect(result.current.second.composer.isLoaded).toBe(true))

    expect(result.current.first.composer.isStashClaimant).toBe(true)
    expect(result.current.second.composer.isStashClaimant).toBe(false)

    await waitFor(async () => expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(bigId))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(restoreSpy.mock.calls.map((call) => call[2])).toEqual([bigId])
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(bigId)
    expect(await db.drafts.get(ambientId)).toBeDefined()
  })
})

const aoWorkspaceId = "ws_adopt"
const aoStreamId = "stream_ao"
const aoHostScope = `stream:${aoStreamId}`
const aoConversationId = "conv_ao"
const aoConversationScope = `board:reply:${aoConversationId}`

function seedAoStream(overrides: Record<string, unknown> = {}): Promise<unknown> {
  return db.streams.put({
    id: aoStreamId,
    workspaceId: aoWorkspaceId,
    type: "channel",
    visibility: "private",
    rootStreamId: null,
    archivedAt: null,
    ...overrides,
  } as never)
}

function seedAoConversation(): Promise<unknown> {
  return db.conversations.put({
    id: aoConversationId,
    workspaceId: aoWorkspaceId,
    _lastActivityMs: 1,
    _cachedAt: 1,
    conversation: { id: aoConversationId, streamId: aoStreamId, messageIds: ["msg_1", "msg_2"] },
    openingMessage: { id: "msg_1" },
    recentMessages: [],
  } as never)
}

function aoDraft(id: string, scope: string, extra: Partial<CachedDraft> = {}): CachedDraft {
  return {
    id,
    workspaceId: aoWorkspaceId,
    scope,
    contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: id }] }] },
    attachments: [],
    clientUpdatedAt: 1000,
    baseVersion: 7,
    ...extra,
  } as CachedDraft
}

function useAoHarness(key: string, targetHost?: string) {
  const composer = useDraftComposer({ workspaceId: aoWorkspaceId, draftKey: key, scopeId: key })
  const stash = useStashComposer(
    composer,
    aoWorkspaceId,
    key,
    targetHost ? { targetHost, disarmTarget: () => clearComposerTarget(aoWorkspaceId, targetHost) } : undefined
  )
  return { composer, stash }
}

async function upsertOpsFor(draftId: string) {
  const ops = await db.pendingOperations.where("type").equals("upsert_draft").toArray()
  return ops.filter((op) => op.payload.draftId === draftId)
}

describe("restoring a draft that belongs to another surface (adopt vs move)", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.composerTarget.clear()
    await db.pendingOperations.clear()
    await db.streams.clear()
    await db.conversations.clear()
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
    await seedAoStream()
    await seedAoConversation()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("adopts a conversation's draft in the timeline: the row never moves, the host targets it", async () => {
    await db.drafts.bulkAdd([aoDraft("draft_conv", aoConversationScope), aoDraft("draft_host", aoHostScope)])
    await db.composerLoaded.put({ scope: aoHostScope, workspaceId: aoWorkspaceId, draftId: "draft_host" })
    await seedDraftCacheFromIdb(aoWorkspaceId)

    const { result } = renderHook(() => useAoHarness(aoHostScope, aoHostScope), { wrapper })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_conv"))

    await act(async () => {
      await result.current.stash.handleRestoreStashed("draft_conv")
    })

    expect((await db.drafts.get("draft_conv"))?.scope).toBe(aoConversationScope)
    expect(await upsertOpsFor("draft_conv")).toHaveLength(0)
    expect((await db.composerLoaded.get([aoWorkspaceId, aoConversationScope]))?.draftId).toBe("draft_conv")
    expect((await db.composerTarget.get([aoWorkspaceId, aoHostScope]))?.scope).toBe(aoConversationScope)
    expect((await db.composerLoaded.get([aoWorkspaceId, aoHostScope]))?.draftId).toBe("draft_host")
  })

  it("moves a stream draft into a conversation composer, preserving the row and forcing the push", async () => {
    await db.drafts.bulkAdd([aoDraft("draft_stream", aoHostScope), aoDraft("draft_host", aoConversationScope)])
    await db.composerLoaded.put({ scope: aoConversationScope, workspaceId: aoWorkspaceId, draftId: "draft_host" })
    await db.pendingOperations.add({
      id: "op_inflight",
      workspaceId: aoWorkspaceId,
      type: "upsert_draft",
      payload: { draftId: "draft_stream", writeId: "write_inflight" },
      createdAt: 1,
      retryCount: 0,
    } as never)
    await seedDraftCacheFromIdb(aoWorkspaceId)

    const { result } = renderHook(() => useAoHarness(aoConversationScope), { wrapper })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_stream"))

    await act(async () => {
      await result.current.stash.handleRestoreStashed("draft_stream")
    })

    const moved = await db.drafts.get("draft_stream")
    expect(moved).toMatchObject({ id: "draft_stream", scope: aoConversationScope, baseVersion: 7 })
    const ops = await upsertOpsFor("draft_stream")
    expect(ops).toHaveLength(1)
    expect(ops[0].id).not.toBe("op_inflight")
    expect(ops[0].startedAt).toBeUndefined()
    expect(ops[0].payload.priorWriteIds).toContain("write_inflight")
    expect((await db.composerLoaded.get([aoWorkspaceId, aoConversationScope]))?.draftId).toBe("draft_stream")
    expect(await db.drafts.get("draft_host")).toBeDefined()
  })

  it("takes over a row checked out under another scope — never a refusal (v2)", async () => {
    await db.drafts.bulkAdd([aoDraft("draft_stream", aoHostScope), aoDraft("draft_host", aoConversationScope)])
    await db.composerLoaded.put({ scope: aoConversationScope, workspaceId: aoWorkspaceId, draftId: "draft_host" })
    await seedDraftCacheFromIdb(aoWorkspaceId)

    const { result } = renderHook(() => useAoHarness(aoConversationScope), { wrapper })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_stream"))
    await db.composerLoaded.put({ scope: aoHostScope, workspaceId: aoWorkspaceId, draftId: "draft_stream" })

    await act(async () => {
      expect(await result.current.stash.handleRestoreStashed("draft_stream")).toEqual({ ok: true })
    })

    expect((await db.drafts.get("draft_stream"))?.scope).toBe(aoConversationScope)
    expect((await db.composerLoaded.get([aoWorkspaceId, aoConversationScope]))?.draftId).toBe("draft_stream")
    expect(await db.composerLoaded.get([aoWorkspaceId, aoHostScope])).toBeUndefined()
    expect(await db.drafts.get("draft_host")).toBeDefined()
  })

  it("leaves both drafts untouched when the row is gone by the time the click lands", async () => {
    await db.drafts.bulkAdd([aoDraft("draft_stream", aoHostScope), aoDraft("draft_host", aoConversationScope)])
    await db.composerLoaded.put({ scope: aoConversationScope, workspaceId: aoWorkspaceId, draftId: "draft_host" })
    await seedDraftCacheFromIdb(aoWorkspaceId)

    const { result } = renderHook(() => useAoHarness(aoConversationScope), { wrapper })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_stream"))
    await db.drafts.delete("draft_stream")

    await act(async () => {
      expect(await result.current.stash.handleRestoreStashed("draft_stream")).toEqual({
        ok: false,
        reason: "missing",
      })
    })

    expect((await db.composerLoaded.get([aoWorkspaceId, aoConversationScope]))?.draftId).toBe("draft_host")
    expect(await db.composerTarget.get([aoWorkspaceId, aoHostScope])).toBeUndefined()
  })

  it("refuses to adopt once the host stream resolves encrypted", async () => {
    await db.drafts.bulkAdd([aoDraft("draft_conv", aoConversationScope), aoDraft("draft_host", aoHostScope)])
    await db.composerLoaded.put({ scope: aoHostScope, workspaceId: aoWorkspaceId, draftId: "draft_host" })
    await seedDraftCacheFromIdb(aoWorkspaceId)

    const { result } = renderHook(() => useAoHarness(aoHostScope, aoHostScope), { wrapper })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_conv"))
    act(() => result.current.stash.setPileOpen(true))
    await seedAoStream({ e2eEnabled: true })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_conv"))

    await act(async () => {
      expect(await result.current.stash.handleRestoreStashed("draft_conv")).toEqual({
        ok: false,
        reason: "host-ineligible",
      })
    })

    expect(await db.composerTarget.get([aoWorkspaceId, aoHostScope])).toBeUndefined()
    expect(await db.composerLoaded.get([aoWorkspaceId, aoConversationScope])).toBeUndefined()
    expect((await db.drafts.get("draft_conv"))?.scope).toBe(aoConversationScope)
  })
})

describe("restoreDraftHere — re-plan on mid-restore drift", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.composerTarget.clear()
    await db.pendingOperations.clear()
    await db.streams.clear()
    await db.conversations.clear()
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("re-plans a move into an adopt when the row is re-homed during the flush", async () => {
    await seedAoStream()
    await seedAoConversation()
    const subtopicScope = `board:subtopic:${aoStreamId}:msg_1`
    await db.drafts.put(aoDraft("draft_drift", subtopicScope))
    await seedDraftCacheFromIdb(aoWorkspaceId)

    function useDriftHarness() {
      const composer = useDraftComposer({ workspaceId: aoWorkspaceId, draftKey: aoHostScope, scopeId: aoHostScope })
      const wrapped = {
        ...composer,
        flushDraft: async () => {
          const live = await db.drafts.get("draft_drift")
          if (live && live.scope === subtopicScope) {
            const { migrateLocalDraftScope } = await import("@/sync/draft-sync")
            await migrateLocalDraftScope(aoWorkspaceId, subtopicScope, { ...live, scope: aoConversationScope })
          }
        },
      }
      const stash = useStashComposer(wrapped as never, aoWorkspaceId, aoHostScope, {
        targetHost: aoHostScope,
        disarmTarget: () => clearComposerTarget(aoWorkspaceId, aoHostScope),
      })
      return { stash }
    }

    const { result } = renderHook(() => useDriftHarness(), { wrapper })
    await waitFor(() => expect(result.current.stash.drafts.map((d) => d.id)).toContain("draft_drift"))

    await act(async () => {
      expect(await result.current.stash.handleRestoreStashed("draft_drift")).toEqual({ ok: true })
    })

    expect((await db.drafts.get("draft_drift"))?.scope).toBe(aoConversationScope)
    expect((await db.composerTarget.get([aoWorkspaceId, aoHostScope]))?.scope).toBe(aoConversationScope)
    expect((await db.composerLoaded.get([aoWorkspaceId, aoConversationScope]))?.draftId).toBe("draft_drift")
  })
})

describe("planDraftRestore", () => {
  it("should plan navigate when a branch-reply draft is restored into a host that can retarget", () => {
    expect(
      planDraftRestore({
        hostScope: "stream:stream_s",
        targetHost: "stream:stream_s",
        draftScope: "board:branch-reply:conv_branch",
        draftSource: { kind: "branch", conversationId: "conv_branch" },
      })
    ).toEqual({ action: "navigate", conversationId: "conv_branch" })
  })
})
