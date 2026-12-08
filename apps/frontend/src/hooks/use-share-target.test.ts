import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { JSONContent } from "@threahq/types"
import { db, type CachedDraft, type DraftAttachment } from "@/db"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { attachmentsApi } from "@/api/attachments"
import { bumpAccountGeneration } from "@/db/event-writes"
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

describe("saveShareContent keeps the shared attachments per workspace", () => {
  beforeEach(async () => {
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
  })

  it("should merge into its own workspace's loaded draft when another workspace has one at the same scope", async () => {
    const draftB = draft("draft_b", "ws_b", [attachmentB])
    await db.drafts.bulkPut([draft("draft_a", "ws_a", [attachmentA]), draftB])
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

    expect(await db.drafts.orderBy("id").toArray()).toEqual([
      expect.objectContaining({
        id: "draft_a",
        workspaceId: "ws_a",
        contentJson: sharedContent,
        attachments: [attachmentA],
      }),
      draftB,
    ])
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
