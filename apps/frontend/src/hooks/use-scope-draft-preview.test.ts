import { describe, it, expect, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import type { JSONContent } from "@threahq/types"
import { db } from "@/db"
import {
  useScopeDraftPreview,
  useThreadDraft,
  useBoardDraftPayloadScopes,
  useBoardScopeDraftIndex,
  useBoardCheckedOutDraftScopes,
  useBoardSubtopicDraftIndex,
  __clearBoardDraftsRegistry,
} from "./use-scope-draft-preview"

const workspaceId = "ws_1"
const scope = "board:reply:conv_1"

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
})

async function seedContent(id: string, draftScope: string, contentJson: JSONContent, clientUpdatedAt: number) {
  await db.drafts.add({ id, workspaceId, scope: draftScope, contentJson, attachments: [], clientUpdatedAt })
}

async function seed(id: string, draftScope: string, text: string, clientUpdatedAt: number) {
  await seedContent(id, draftScope, doc(text), clientUpdatedAt)
}

beforeEach(async () => {
  __clearBoardDraftsRegistry()
  await db.drafts.clear()
  await db.composerLoaded.clear()
})

describe("useScopeDraftPreview", () => {
  it("prefers the checked-out row over a newer stashed sibling", async () => {
    await seed("draft_loaded", scope, "checked out body", 1000)
    await seed("draft_stashed", scope, "newer stashed body", 2000)
    await db.composerLoaded.put({ scope, workspaceId, draftId: "draft_loaded" })

    const { result } = renderHook(() => useScopeDraftPreview(workspaceId, scope))
    await waitFor(() =>
      expect(result.current).toMatchObject({ draftId: "draft_loaded", preview: "checked out body", isCheckedOut: true })
    )
  })

  it("falls back to the newest row (not checked out) when the pointer is absent — the roamed-draft shape", async () => {
    await seed("draft_old", scope, "older", 1000)
    await seed("draft_new", scope, "newest roamed body", 2000)

    const { result } = renderHook(() => useScopeDraftPreview(workspaceId, scope))
    await waitFor(() =>
      expect(result.current).toMatchObject({ draftId: "draft_new", preview: "newest roamed body", isCheckedOut: false })
    )
  })
})

describe("useThreadDraft", () => {
  const anchorId = "msg_anchor"
  const threadScope = `thread:${anchorId}`

  it("never reads null across the promotion rescope, then serves the row from the stream key", async () => {
    await seed("draft_thread", threadScope, "reply in progress", 1000)
    const threadId = "stream_thread"

    const seen: (ReturnType<typeof useThreadDraft> | null)[] = []
    const { result } = renderHook(() => {
      const draft = useThreadDraft(workspaceId, anchorId, threadId)
      seen.push(draft)
      return draft
    })
    await waitFor(() => expect(result.current?.draftId).toBe("draft_thread"))

    // The promotion rescope, exactly as `rescopeScopeDrafts` does it: one
    // transaction, so no emission can observe the row under neither key.
    seen.length = 0
    await db.transaction("rw", db.drafts, async () => {
      const row = await db.drafts.get("draft_thread")
      await db.drafts.put({ ...row!, scope: `stream:${threadId}`, clientUpdatedAt: 2000 })
    })
    await waitFor(async () => expect((await db.drafts.get("draft_thread"))?.scope).toBe(`stream:${threadId}`))
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))
    expect(seen.filter((entry) => entry === null)).toEqual([])
    expect(result.current?.draftId).toBe("draft_thread")

    // Proof the read now comes through the stream key: without the thread id
    // there is no anchor-keyed row left to find.
    const anchorOnly = renderHook(() => useThreadDraft(workspaceId, anchorId))
    expect(anchorOnly.result.current).toBeNull()
  })

  it("hides a stashed thread draft, and shows it again once it is checked out", async () => {
    await db.drafts.add({
      id: "draft_stashed",
      workspaceId,
      scope: threadScope,
      contentJson: doc("put away"),
      attachments: [],
      clientUpdatedAt: 2000,
      stashedAt: 1500,
    })
    // Control on the same snapshot: a live thread draft on another anchor still
    // advertises, so the null below is the stash flag's doing.
    await seed("draft_live", "thread:msg_other", "live", 1000)

    const { result } = renderHook(() => useThreadDraft(workspaceId, anchorId))
    const control = renderHook(() => useThreadDraft(workspaceId, "msg_other"))
    await waitFor(() => expect(control.result.current?.draftId).toBe("draft_live"))
    expect(result.current).toBeNull()

    await db.composerLoaded.put({ scope: threadScope, workspaceId, draftId: "draft_stashed" })
    await waitFor(() => expect(result.current).toMatchObject({ draftId: "draft_stashed", isCheckedOut: true }))
  })
})

describe("useBoardCheckedOutDraftScopes", () => {
  it("holds an emptied checked-out scope the preview index drops, and releases it when the row goes", async () => {
    await seed("draft_1", scope, "body", 1000)
    await db.composerLoaded.put({ scope, workspaceId, draftId: "draft_1" })

    const { result } = renderHook(() => useBoardCheckedOutDraftScopes(workspaceId))
    const preview = renderHook(() => useScopeDraftPreview(workspaceId, scope))
    await waitFor(() => expect([...result.current]).toEqual([scope]))

    const row = await db.drafts.get("draft_1")
    await db.drafts.put({ ...row!, contentJson: doc(""), clientUpdatedAt: 2000 })
    await waitFor(() => expect(preview.result.current).toBeNull())
    expect([...result.current]).toEqual([scope])

    await db.drafts.delete("draft_1")
    await waitFor(() => expect([...result.current]).toEqual([]))
  })
})

describe("stashed rows (durable stash, chunk 4)", () => {
  it("never advertises a stashed row — the resting button rests instead of un-doing the stash", async () => {
    await db.drafts.add({
      id: "d_stashed",
      workspaceId,
      scope,
      contentJson: doc("put away"),
      attachments: [],
      clientUpdatedAt: 2000,
      stashedAt: 1500,
    })
    // Control: an OLDER roamed (non-stashed) sibling is what gets advertised —
    // proving the filter picked by flag, not by recency accident.
    await seed("d_roamed", scope, "roamed body", 1000)

    const { result } = renderHook(() => useScopeDraftPreview(workspaceId, scope))
    await waitFor(() => expect(result.current?.draftId).toBe("d_roamed"))
  })
})

describe("sub-topic fork indicator", () => {
  it("should keep the sub-topic fork indicator when its draft is stashed", async () => {
    const subtopicScope = "board:subtopic:stream_s:msg_fork"
    await db.drafts.add({
      id: "d_put_away",
      workspaceId,
      scope: subtopicScope,
      contentJson: doc("put away"),
      attachments: [],
      clientUpdatedAt: 2000,
      stashedAt: 1500,
    })

    const { result } = renderHook(() => useBoardSubtopicDraftIndex(workspaceId))

    await waitFor(() =>
      expect(result.current.get("msg_fork")).toMatchObject({ draftId: "d_put_away", scope: subtopicScope })
    )
  })
})

describe("membership vs advertising (payloadScopes)", () => {
  it("keeps a stashed-only scope in the membership set while the advertise index drops it", async () => {
    await db.drafts.add({
      id: "d_member",
      workspaceId,
      scope,
      contentJson: doc("stashed away"),
      attachments: [],
      clientUpdatedAt: 2000,
      stashedAt: 1500,
    })
    await seed("d_other", "board:reply:conv_2", "live", 1000)

    const membership = renderHook(() => useBoardDraftPayloadScopes(workspaceId))
    const advertise = renderHook(() => useBoardScopeDraftIndex(workspaceId))
    await waitFor(() => expect(membership.result.current.has(scope)).toBe(true))
    expect(membership.result.current.has("board:reply:conv_2")).toBe(true)
    expect(advertise.result.current.has(scope)).toBe(false)
    expect(advertise.result.current.has("board:reply:conv_2")).toBe(true)
  })
})

// Named after the staging failure it guards (Kris, 2026-08-06): "stashing on the
// board … leaves the board's preview composer (the button) still showing it as
// if the draft is there and then loads with the drafts despite explicitly
// stashing". The full round-trip through the REAL stash machinery: stash →
// button rests (no advertisement, so no auto-restore either) while the pile
// still offers the row.
describe("staging repro: stash on the board sticks", () => {
  it("after stashLoadedDraft the resting button advertises nothing and the pile still has the row", async () => {
    const { stashLoadedDraft, upsertLoadedDraft } = await import("./use-draft-message")
    const { resetDraftStoreCache, seedDraftCacheFromIdb } = await import("@/stores/draft-store")
    const { useStashedDrafts } = await import("./use-stashed-drafts")
    resetDraftStoreCache()
    await db.pendingOperations.clear()
    await db.streams.clear()
    await db.conversations.clear()
    await db.streams.put({
      id: "stream_rt",
      workspaceId,
      type: "channel",
      visibility: "private",
      rootStreamId: null,
      archivedAt: null,
    } as never)
    await db.conversations.put({
      id: "conv_rt",
      workspaceId,
      _lastActivityMs: 1,
      _cachedAt: 1,
      conversation: { id: "conv_rt", streamId: "stream_rt", messageIds: ["msg_rt"] },
      openingMessage: { id: "msg_rt" },
      recentMessages: [],
    } as never)
    const rtScope = "board:reply:conv_rt"
    await upsertLoadedDraft(workspaceId, rtScope, { contentJson: doc("typed on the board"), attachments: [] })
    await seedDraftCacheFromIdb(workspaceId)

    // Observe the loaded advertisement first so the negative assertion below
    // cannot pass merely because the live query has not hydrated yet.
    const preview = renderHook(() => useScopeDraftPreview(workspaceId, rtScope))
    await waitFor(() => expect(preview.result.current).toMatchObject({ preview: "typed on the board" }))

    const stashedId = await stashLoadedDraft(workspaceId, rtScope)
    expect(stashedId).not.toBeNull()

    // Button rests: nothing advertised, so the open-time auto-restore
    // (restoreStashedIdOnMount derives from this same preview) has nothing to fire.
    await waitFor(() => expect(preview.result.current).toBeNull())
    // The pile still offers the row — stash hides it from the button, never
    // from the picker.
    const pile = renderHook(() => useStashedDrafts(workspaceId, rtScope))
    await waitFor(() => expect(pile.result.current.drafts.map((d) => d.id)).toContain(stashedId))
    preview.unmount()
    pile.unmount()
  })
})
