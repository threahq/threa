import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { stashLoadedDraft, restoreStashedDraftToComposer, upsertLoadedDraft } from "./use-draft-message"
import type { JSONContent } from "@threahq/types"
import { db, type CachedDraft } from "@/db"
import { resetDraftStoreCache } from "@/stores/draft-store"
import { useStashedDrafts } from "./use-stashed-drafts"
import * as draftComposerModule from "./use-draft-composer"

const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
})
const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }

const workspaceId = "ws_123"
const scope = "stream:stream_456"

beforeEach(async () => {
  resetDraftStoreCache()
  await db.drafts.clear()
  await db.composerLoaded.clear()
  await db.pendingOperations.clear()
})

describe("stashLoadedDraft (pointer-move stash)", () => {
  it("detaches the loaded pointer but keeps the row at rest, so it roams as a stash entry", async () => {
    const loaded = await upsertLoadedDraft(workspaceId, scope, { contentJson: makeDoc("draft body"), attachments: [] })
    expect((await db.composerLoaded.get([workspaceId, scope]))?.draftId).toBe(loaded.id)

    const stashedId = await stashLoadedDraft(workspaceId, scope)

    expect(stashedId).toBe(loaded.id)
    // Pointer cleared; the row is preserved (not deleted) so it stays a stash entry
    // and keeps roaming — no plaintext snapshot into a new row.
    expect(await db.composerLoaded.get([workspaceId, scope])).toBeUndefined()
    const row = await db.drafts.get(loaded.id)
    expect(row).toBeDefined()
    // Durable stash (chunk 4): the marker is set WITHOUT bumping recency, and a
    // push is enqueued so it roams to every device.
    expect(row?.stashedAt).toEqual(expect.any(Number))
    expect(row?.clientUpdatedAt).toBe(loaded.clientUpdatedAt)
  })

  it("a MECHANICAL detach (putAway: false) clears the pointer without the durable marker", async () => {
    const loaded = await upsertLoadedDraft(workspaceId, scope, { contentJson: makeDoc("armed reply"), attachments: [] })

    const stashedId = await stashLoadedDraft(workspaceId, scope, { putAway: false })

    expect(stashedId).toBe(loaded.id)
    expect(await db.composerLoaded.get([workspaceId, scope])).toBeUndefined()
    // No marker: a disarm is "stop replying here", not "put the draft away" —
    // the board button and auto-restore must keep advertising it everywhere.
    expect((await db.drafts.get(loaded.id))?.stashedAt ?? null).toBeNull()
  })

  it("keeps a sealed E2E row at rest — never writes plaintext (E2EE-4)", async () => {
    await db.drafts.put({
      id: "draft_sealed",
      workspaceId,
      scope,
      contentJson: EMPTY_DOC,
      attachments: [],
      ciphertext: "ct_sealed",
      envelope: { v: 2 },
      e2eVersion: 2,
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope, workspaceId, draftId: "draft_sealed" })

    const stashedId = await stashLoadedDraft(workspaceId, scope)

    expect(stashedId).toBe("draft_sealed")
    const row = await db.drafts.get("draft_sealed")
    expect(row?.ciphertext).toBe("ct_sealed")
    // Still ciphertext-only at rest after stashing.
    expect(row?.contentJson).toEqual(EMPTY_DOC)
    expect(await db.composerLoaded.get([workspaceId, scope])).toBeUndefined()
  })
})

describe("restoreStashedDraftToComposer (pointer-move restore)", () => {
  it("points the scope at the chosen row; the previously-loaded one becomes the stash entry", async () => {
    const first = await upsertLoadedDraft(workspaceId, scope, { contentJson: makeDoc("first"), attachments: [] })
    await stashLoadedDraft(workspaceId, scope)
    const second = await upsertLoadedDraft(workspaceId, scope, { contentJson: makeDoc("second"), attachments: [] })
    expect((await db.composerLoaded.get([workspaceId, scope]))?.draftId).toBe(second.id)

    await restoreStashedDraftToComposer(workspaceId, scope, first.id)

    expect((await db.composerLoaded.get([workspaceId, scope]))?.draftId).toBe(first.id)
    // Both rows survive (nothing deleted) — `second` is now the stash entry.
    expect(await db.drafts.get(first.id)).toBeDefined()
    expect(await db.drafts.get(second.id)).toBeDefined()
    // Restoring UN-stashes: the durable marker set by the stash clears and the
    // clear is pushed (chunk 4).
    expect((await db.drafts.get(first.id))?.stashedAt).toBeNull()
  })
})

const pileWorkspaceId = "ws_pile"

function draftRow(overrides: Partial<CachedDraft> & { id: string; scope: string }): CachedDraft {
  return {
    workspaceId: pileWorkspaceId,
    contentJson: makeDoc(overrides.id),
    attachments: [],
    clientUpdatedAt: 1000,
    baseVersion: 1,
    ...overrides,
  } as CachedDraft
}

function seedStream(id: string, overrides: Record<string, unknown> = {}): Promise<unknown> {
  return db.streams.put({
    id,
    workspaceId: pileWorkspaceId,
    type: "channel",
    visibility: "private",
    rootStreamId: null,
    archivedAt: null,
    ...overrides,
  } as never)
}

/** A cached board post: `messageIds` + the opening id drive `planBoardReply`,
 *  `recentMessages` the recency-biased landing stream. */
function seedConversation(
  id: string,
  streamId: string,
  opts: {
    messageIds?: string[]
    openingMessageId?: string | null
    lastActiveStreamId?: string
    topicSummary?: string
  } = {}
): Promise<unknown> {
  const openingMessageId = opts.openingMessageId === undefined ? "msg_1" : opts.openingMessageId
  return db.conversations.put({
    id,
    workspaceId: pileWorkspaceId,
    _lastActivityMs: 1,
    _cachedAt: 1,
    conversation: { id, streamId, messageIds: opts.messageIds ?? ["msg_1", "msg_2"], topicSummary: opts.topicSummary },
    openingMessage: openingMessageId ? { id: openingMessageId } : null,
    recentMessages: opts.lastActiveStreamId ? [{ streamId: opts.lastActiveStreamId }] : [],
  } as never)
}

/** Seed a `message_created` event so a `thread:<anchor>` draft resolves a host stream. */
function seedThreadAnchor(messageId: string, streamId: string): Promise<unknown> {
  return db.events.put({
    id: `evt_${messageId}`,
    workspaceId: pileWorkspaceId,
    streamId,
    eventType: "message_created",
    payload: { messageId },
    sequence: "1",
    _sequenceNum: 1,
    actorId: null,
    actorType: null,
    createdAt: new Date(1000).toISOString(),
  } as never)
}

async function expectPile(scope: string, ids: string[]) {
  const { result, unmount } = renderHook(() => useStashedDrafts(pileWorkspaceId, scope))
  await waitFor(() => expect(result.current.drafts.map((d) => d.id).sort()).toEqual([...ids].sort()))
  unmount()
}

describe("useStashedDrafts — pile membership", () => {
  beforeEach(async () => {
    await db.conversations.clear()
    await db.conversationMessages.clear()
    await db.streams.clear()
    await db.events.clear()
  })

  it("shares a pile both ways between a stream and a conversation anchored in it", async () => {
    await seedStream("stream_s")
    await seedConversation("conv_1", "stream_s")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_conv", scope: "board:reply:conv_1", clientUpdatedAt: 2000 }),
    ])

    await expectPile("board:reply:conv_1", ["draft_stream", "draft_conv"])
    await expectPile("stream:stream_s", ["draft_stream", "draft_conv"])
  })

  it("reaches a top-level draft downward into a thread composer's pile", async () => {
    await seedStream("stream_s")
    await seedThreadAnchor("msg_9", "stream_s")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_thread", scope: "thread:msg_9" }),
    ])

    await expectPile("thread:msg_9", ["draft_thread", "draft_stream"])
  })

  it("does not match two unresolvable conversations to each other", async () => {
    await seedStream("stream_s")
    await seedThreadAnchor("msg_a", "stream_s")
    await seedThreadAnchor("msg_b", "stream_s")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_a", scope: "thread:msg_a" }),
      draftRow({ id: "draft_b", scope: "thread:msg_b" }),
      // The control row: top level, so it reaches BOTH threads (R2). Without it
      // an all-own pile would satisfy the assertion on its very first frame,
      // before the shared context has resolved anything.
      draftRow({ id: "draft_top", scope: "stream:stream_s" }),
    ])

    await expectPile("thread:msg_a", ["draft_a", "draft_top"])
    await expectPile("thread:msg_b", ["draft_b", "draft_top"])
  })

  it("puts a sub-topic fork off a conversation's message in that conversation's pile, never in another's", async () => {
    await seedStream("stream_s")
    await seedConversation("conv_c", "stream_s", { messageIds: ["msg_c"] })
    await seedConversation("conv_d", "stream_s", { messageIds: ["msg_d"] })
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_fork", scope: "board:subtopic:stream_s:msg_c" }),
      draftRow({ id: "draft_top", scope: "stream:stream_s" }),
    ])

    await expectPile("board:reply:conv_c", ["draft_fork", "draft_top"])
    await expectPile("stream:stream_s", ["draft_fork", "draft_top"])
    await expectPile("board:reply:conv_d", ["draft_top"])
  })

  it("keeps a draft under a different root stream out of the pile", async () => {
    await seedStream("stream_s")
    await seedStream("stream_other")
    await seedStream("stream_other_t", { type: "thread", rootStreamId: "stream_other" })
    await seedConversation("conv_other", "stream_other")
    await seedThreadAnchor("msg_other", "stream_other")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_other", scope: "stream:stream_other" }),
      draftRow({ id: "draft_other_thread_stream", scope: "stream:stream_other_t" }),
      draftRow({ id: "draft_other_conv", scope: "board:reply:conv_other" }),
      draftRow({ id: "draft_other_anchor", scope: "thread:msg_other" }),
      draftRow({ id: "draft_other_subtopic", scope: "board:subtopic:stream_other:msg_z" }),
    ])

    await expectPile("stream:stream_s", ["draft_stream"])
  })

  it("offers a draft checked out under ANOTHER scope, marked checkedOutElsewhere; hides only this host's own loaded one", async () => {
    await seedStream("stream_s")
    await seedConversation("conv_1", "stream_s")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_conv", scope: "board:reply:conv_1" }),
    ])
    // Loaded under the timeline scope — v1 hid this row from every other pile,
    // which (pointers never detaching on navigation) meant nothing ever shared
    // without an explicit stash. v2 offers it; a tap takes it over (chunk 2).
    await db.composerLoaded.put({ scope: "stream:stream_s", workspaceId: pileWorkspaceId, draftId: "draft_stream" })

    const { result, unmount } = renderHook(() => useStashedDrafts(pileWorkspaceId, "board:reply:conv_1"))
    await waitFor(() => expect(result.current.drafts.map((d) => d.id).sort()).toEqual(["draft_conv", "draft_stream"]))
    expect(result.current.originByDraftId.get("draft_stream")?.checkedOutElsewhere).toBe(true)
    expect(result.current.originByDraftId.get("draft_conv")?.checkedOutElsewhere).toBe(false)
    unmount()

    // Control: the host whose OWN composer holds the draft does not see it in
    // its pile (it is already on screen) — the exclusion that remains.
    const host = renderHook(() => useStashedDrafts(pileWorkspaceId, "stream:stream_s"))
    await waitFor(() => expect(host.result.current.drafts.map((d) => d.id)).toEqual(["draft_conv"]))
    host.unmount()
  })

  it("excludes an empty borrowed draft, an archived home, an E2E host, and an uncached conversation", async () => {
    await seedStream("stream_s")
    await seedStream("stream_archived", { archivedAt: "2026-01-01T00:00:00Z" })
    await seedStream("stream_sealed", { e2eEnabled: true })
    await seedConversation("conv_1", "stream_s")
    await seedConversation("conv_archived", "stream_archived")
    await seedConversation("conv_sealed", "stream_sealed")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_empty", scope: "board:reply:conv_1", contentJson: EMPTY_DOC }),
      draftRow({ id: "draft_uncached", scope: "board:reply:conv_missing" }),
      draftRow({ id: "draft_archived", scope: "stream:stream_archived" }),
      draftRow({ id: "draft_archived_conv", scope: "board:reply:conv_archived" }),
      draftRow({ id: "draft_sealed", scope: "stream:stream_sealed" }),
      draftRow({ id: "draft_sealed_conv", scope: "board:reply:conv_sealed" }),
    ])

    await expectPile("stream:stream_s", ["draft_stream"])
    // An archived or sealed host keeps a scope-exact pile — never widened, and
    // its rows never leak into another host's.
    await expectPile("stream:stream_archived", ["draft_archived"])
    await expectPile("stream:stream_sealed", ["draft_sealed"])
    await expectPile("board:reply:conv_sealed", ["draft_sealed_conv"])
  })

  it("resolves a conversation that caches only after the first frame (unknown is never latched)", async () => {
    await seedStream("stream_s")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_conv", scope: "board:reply:conv_late" }),
    ])

    const { result } = renderHook(() => useStashedDrafts(pileWorkspaceId, "stream:stream_s"))
    await waitFor(() => expect(result.current.drafts.map((d) => d.id)).toEqual(["draft_stream"]))

    await act(async () => {
      await seedConversation("conv_late", "stream_s")
    })
    await waitFor(() => expect(result.current.drafts.map((d) => d.id).sort()).toEqual(["draft_conv", "draft_stream"]))
  })

  it("should keep the pile scope-exact when the host stream is not cached", async () => {
    await seedConversation("conv_pad", "stream_pad")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_pad", scope: "stream:stream_pad" }),
      draftRow({ id: "draft_pad_conv", scope: "board:reply:conv_pad", clientUpdatedAt: 2000 }),
    ])

    const { result, unmount } = renderHook(() => useStashedDrafts(pileWorkspaceId, "stream:stream_pad"))
    await waitFor(() => expect(result.current.drafts.map((d) => d.id)).toEqual(["draft_pad"]))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(result.current.drafts.map((d) => d.id)).toEqual(["draft_pad"])
    unmount()
  })

  it("should offer an own-scope draft when it carries only context refs", async () => {
    await seedStream("stream_s")
    await db.drafts.bulkAdd([
      draftRow({
        id: "draft_refs_only",
        scope: "stream:stream_s",
        contentJson: EMPTY_DOC,
        contextRefs: [
          {
            refKind: "thread",
            conversationId: null,
            streamId: "stream_src",
            fromMessageId: null,
            toMessageId: null,
            status: "ready",
            fingerprint: null,
            errorMessage: null,
          },
        ],
      } as Partial<CachedDraft> & { id: string; scope: string }),
    ])

    await expectPile("stream:stream_s", ["draft_refs_only"])
  })

  it("holds membership while the picker is open, even as the home stream moves", async () => {
    await seedStream("stream_s")
    await seedStream("stream_other")
    await seedConversation("conv_1", "stream_s")
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_stream", scope: "stream:stream_s" }),
      draftRow({ id: "draft_conv", scope: "board:reply:conv_1" }),
    ])

    const { result } = renderHook(() => useStashedDrafts(pileWorkspaceId, "stream:stream_s"))
    await waitFor(() => expect(result.current.drafts).toHaveLength(2))

    act(() => result.current.setPileOpen(true))
    await act(async () => {
      await seedConversation("conv_1", "stream_other")
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(result.current.drafts.map((d) => d.id).sort()).toEqual(["draft_conv", "draft_stream"])

    act(() => result.current.setPileOpen(false))
    await waitFor(() => expect(result.current.drafts.map((d) => d.id)).toEqual(["draft_stream"]))
  })
})

describe("restoreStashedDraftToComposer — id validated in the txn (INV-20)", () => {
  it("follows a re-key that landed mid-restore instead of pointing at the retired id", async () => {
    const { migrateLocalDraftId } = await import("@/sync/draft-sync")
    const { resetDraftResolutionGuard } = await import("@/sync/draft-resolution-guard")
    resetDraftResolutionGuard()
    const first = await upsertLoadedDraft(workspaceId, scope, { contentJson: makeDoc("body"), attachments: [] })
    await stashLoadedDraft(workspaceId, scope)
    // A split ack re-keys the row between the caller's read and the restore txn.
    const live = await db.drafts.get(first.id)
    await migrateLocalDraftId(workspaceId, first.id, { ...live!, id: "draft_rekeyed", baseVersion: 4 })

    expect(await restoreStashedDraftToComposer(workspaceId, scope, first.id)).toBe(true)

    // The pointer follows the migration — never the retired id, which would
    // render an empty composer over an orphaned row.
    expect((await db.composerLoaded.get([workspaceId, scope]))?.draftId).toBe("draft_rekeyed")
    expect(await db.drafts.get(first.id)).toBeUndefined()
  })

  it("returns false for a row that is genuinely gone, and points at nothing", async () => {
    expect(await restoreStashedDraftToComposer(workspaceId, scope, "draft_never")).toBe(false)
    expect(await db.composerLoaded.get([workspaceId, scope])).toBeUndefined()
  })
})

describe("navigate rows (openHref)", () => {
  beforeEach(async () => {
    await db.conversations.clear()
    await db.conversationMessages.clear()
    await db.streams.clear()
    await db.events.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should give a conversation row an openHref when its own composer is mounted", async () => {
    await seedStream("stream_s")
    await seedConversation("conv_c", "stream_s", { messageIds: ["msg_c"] })
    await db.drafts.bulkAdd([draftRow({ id: "draft_conv", scope: "board:reply:conv_c" })])
    vi.spyOn(draftComposerModule, "useMountedComposerScopes").mockReturnValue(new Set(["board:reply:conv_c"]))

    const { result, unmount } = renderHook(() => useStashedDrafts(pileWorkspaceId, "stream:stream_s"))
    await waitFor(() => expect(result.current.originByDraftId.get("draft_conv")).toBeDefined())

    const origin = result.current.originByDraftId.get("draft_conv")
    expect({
      openHref: origin?.openHref,
      openConversationId: origin?.openConversationId,
      openCarriesDraft: origin?.openCarriesDraft,
    }).toEqual({
      openHref: `/w/${pileWorkspaceId}/s/stream_s?panel=conv:conv_c&stash=draft_conv`,
      openConversationId: "conv_c",
      openCarriesDraft: true,
    })
    unmount()
  })

  it("gives a branch row a panel deep link to its PARENT conversation, with the stash param", async () => {
    await seedStream("stream_s")
    await seedStream("stream_tb", { type: "thread", rootStreamId: "stream_s", parentAnchorId: "msg_c" })
    await seedConversation("conv_c", "stream_s", { messageIds: ["msg_c"] })
    await seedConversation("conv_branch", "stream_tb", { messageIds: ["msg_branch"] })
    await db.drafts.bulkAdd([
      draftRow({ id: "draft_branch", scope: "board:branch-reply:conv_branch" }),
      // Control: an ordinary conversation row (no mounted composer) navigates
      // nowhere — it restores in place.
      draftRow({ id: "draft_conv", scope: "board:reply:conv_c" }),
    ])

    const { result, unmount } = renderHook(() => useStashedDrafts(pileWorkspaceId, "board:reply:conv_c"))
    await waitFor(() =>
      expect(result.current.originByDraftId.get("draft_branch")?.openHref).toBe(
        `/w/${pileWorkspaceId}/s/stream_s?panel=conv:conv_c&stash=draft_branch`
      )
    )
    expect(result.current.originByDraftId.get("draft_conv")?.openHref ?? null).toBeNull()
    unmount()
  })
})
