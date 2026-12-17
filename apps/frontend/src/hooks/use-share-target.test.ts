import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { JSONContent } from "@threahq/types"
import { db, type CachedDraft, type DraftAttachment } from "@/db"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { attachmentsApi } from "@/api/attachments"
import { bumpAccountGeneration } from "@/db/event-writes"
import { setStorageAccount } from "@/lib/account-storage"
import { stageDraftContent } from "@/lib/drafts/draft-staging"
import { ShareAccountChangedError, useShareTarget } from "./use-share-target"

const scope = "stream:stream_1"

const attachmentA: DraftAttachment = { id: "attach_a", filename: "a.txt", mimeType: "text/plain", sizeBytes: 1 }
const attachmentB: DraftAttachment = { id: "attach_b", filename: "b.txt", mimeType: "text/plain", sizeBytes: 2 }

function draft(id: string, workspaceId: string, attachments: DraftAttachment[]): CachedDraft {
  return {
    id,
    workspaceId,
    scope,
    contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: `${id} body` }] }] },
    attachments,
    clientUpdatedAt: 1000,
  }
}

const sharedContent: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "shared text" }] }],
}

describe("saveShareContent into a stream that already has a draft", () => {
  beforeEach(async () => {
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
  })

  it("should stash the unsent draft whole and load the shared content as a new draft, leaving other workspaces alone", async () => {
    const draftA = draft("draft_a", "ws_a", [attachmentA])
    const draftB = draft("draft_b", "ws_b", [attachmentB])
    await db.drafts.bulkPut([draftA, draftB])
    await db.composerLoaded.bulkPut([
      { scope, workspaceId: "ws_a", draftId: "draft_a" },
      { scope, workspaceId: "ws_b", draftId: "draft_b" },
    ])
    await seedDraftCacheFromIdb("ws_a")
    const { result } = renderHook(() => useShareTarget())

    await result.current.saveShareContent("ws_a", "stream_1", {
      title: null,
      text: "shared text",
      url: null,
      files: [],
    })

    const loadedId = (await db.composerLoaded.get(["ws_a", scope]))?.draftId
    expect({
      stashed: await db.drafts.get("draft_a"),
      loaded: loadedId ? await db.drafts.get(loadedId) : undefined,
      otherWorkspace: await db.drafts.get("draft_b"),
      otherPointer: await db.composerLoaded.get(["ws_b", scope]),
    }).toEqual({
      stashed: { ...draftA, stashedAt: expect.any(Number) },
      loaded: expect.objectContaining({ workspaceId: "ws_a", scope, contentJson: sharedContent, attachments: [] }),
      otherWorkspace: draftB,
      otherPointer: { scope, workspaceId: "ws_b", draftId: "draft_b" },
    })
  })
  it("should keep text typed after the last save in the stashed draft", async () => {
    localStorage.clear()
    setStorageAccount("workos_usr_1")
    const draftA = draft("draft_a", "ws_a", [attachmentA])
    await db.drafts.put(draftA)
    await db.composerLoaded.put({ scope, workspaceId: "ws_a", draftId: "draft_a" })
    await seedDraftCacheFromIdb("ws_a")
    const typed: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "typed after the save" }] }],
    }
    stageDraftContent("ws_a", scope, typed)
    const { result } = renderHook(() => useShareTarget())

    await result.current.saveShareContent("ws_a", "stream_1", {
      title: null,
      text: "shared text",
      url: null,
      files: [],
    })

    expect(await db.drafts.get("draft_a")).toEqual(
      expect.objectContaining({ contentJson: typed, attachments: [attachmentA], stashedAt: expect.any(Number) })
    )
  })
})

describe("a share after the draft was saved past what was staged", () => {
  beforeEach(async () => {
    localStorage.clear()
    setStorageAccount("workos_usr_1")
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
  })

  it("should stash the newer saved draft rather than the older staged text", async () => {
    stageDraftContent("ws_a", scope, {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "older staged" }] }],
    })
    const saved = { ...draft("draft_a", "ws_a", []), clientUpdatedAt: Date.now() + 60_000 }
    await db.drafts.put(saved)
    await db.composerLoaded.put({ scope, workspaceId: "ws_a", draftId: "draft_a" })
    await seedDraftCacheFromIdb("ws_a")
    const { result } = renderHook(() => useShareTarget())

    await result.current.saveShareContent("ws_a", "stream_1", {
      title: null,
      text: "shared text",
      url: null,
      files: [],
    })

    expect(await db.drafts.get("draft_a")).toEqual({ ...saved, stashedAt: expect.any(Number) })
  })
})

describe("a share whose account switches during the upload", () => {
  beforeEach(async () => {
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.draftScratchpads.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should write nothing when the account switches during the upload", async () => {
    vi.spyOn(attachmentsApi, "upload").mockImplementation(async () => {
      bumpAccountGeneration()
      return { id: "attach_up", filename: "up.txt", mimeType: "text/plain", sizeBytes: 1 } as never
    })
    const { result } = renderHook(() => useShareTarget())
    const shared = { title: null, text: "shared text", url: null, files: [new File(["x"], "up.txt")] }

    const outcomes = await Promise.allSettled([
      result.current.createShareDraft("ws_a", shared),
      result.current.saveShareContent("ws_a", "stream_1", shared),
    ])

    expect({
      accountChanged: outcomes.map(
        (outcome) => outcome.status === "rejected" && outcome.reason instanceof ShareAccountChangedError
      ),
      scratchpads: await db.draftScratchpads.toArray(),
      drafts: await db.drafts.toArray(),
    }).toEqual({ accountChanged: [true, true], scratchpads: [], drafts: [] })
  })
})
