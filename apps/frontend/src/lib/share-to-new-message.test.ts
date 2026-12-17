import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { JSONContent } from "@threahq/types"
import { db, type CachedDraft, type DraftAttachment } from "@/db"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { attachmentsApi } from "@/api/attachments"
import { bumpAccountGeneration } from "@/db/event-writes"
import { setStorageAccount } from "@/lib/account-storage"
import { stageDraftContent } from "@/lib/drafts/draft-staging"
import { readDraftTarget, readDraftType, writeDraftTarget } from "@/lib/board-target-store"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"
import { ShareAccountChangedError, saveShareToNewMessage } from "./share-to-new-message"

const scope = NEW_MESSAGE_DRAFT_KEY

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

describe("a share while New message already has a draft", () => {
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
    await saveShareToNewMessage("ws_a", {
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
    await saveShareToNewMessage("ws_a", {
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

describe("where a share is headed", () => {
  beforeEach(async () => {
    localStorage.clear()
    setStorageAccount("workos_usr_1")
    resetDraftStoreCache()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.draftScratchpads.clear()
  })

  it("should leave To: empty and drop the new scratchpad the previous draft was headed for", async () => {
    await db.draftScratchpads.put({
      id: "draft_pad",
      workspaceId: "ws_a",
      displayName: null,
      companionMode: "on",
      createdAt: 1,
    })
    writeDraftTarget("ws_a", "draft_pad")

    await saveShareToNewMessage("ws_a", { title: null, text: "shared text", url: null, files: [] })

    expect({
      target: readDraftTarget("ws_a"),
      type: readDraftType("ws_a"),
      scratchpads: await db.draftScratchpads.toArray(),
    }).toEqual({ target: "", type: "message", scratchpads: [] })
  })
})

describe("a share with a file that fails to upload", () => {
  beforeEach(async () => {
    resetDraftStoreCache()
    await db.drafts.clear()
    await db.composerLoaded.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should keep the text and the uploaded file, and name the file that failed", async () => {
    vi.spyOn(attachmentsApi, "upload").mockImplementation(async (_workspaceId, file) => {
      if (file.name === "bad.mov") throw new Error("upload failed")
      return { id: "attach_ok", filename: file.name, mimeType: "text/plain", sizeBytes: 1 } as never
    })
    const files = [new File(["x"], "ok.txt"), new File(["y"], "bad.mov")]

    const result = await saveShareToNewMessage("ws_a", { title: null, text: "shared text", url: null, files })

    const loadedId = (await db.composerLoaded.get(["ws_a", scope]))?.draftId
    const loaded = loadedId ? await db.drafts.get(loadedId) : undefined
    expect({ result, contentJson: loaded?.contentJson, attachments: loaded?.attachments?.map((a) => a.id) }).toEqual({
      result: { failedFiles: ["bad.mov"] },
      contentJson: sharedContent,
      attachments: ["attach_ok"],
    })
  })

  it("should leave the draft in New message alone when the only shared file fails to upload", async () => {
    await db.drafts.put(draft("draft_a", "ws_a", [attachmentA]))
    await db.composerLoaded.put({ scope, workspaceId: "ws_a", draftId: "draft_a" })
    vi.spyOn(attachmentsApi, "upload").mockRejectedValue(new Error("upload failed"))

    const result = await saveShareToNewMessage("ws_a", {
      title: null,
      text: null,
      url: null,
      files: [new File(["y"], "bad.mov")],
    })

    expect({ result, loadedId: (await db.composerLoaded.get(["ws_a", scope]))?.draftId }).toEqual({
      result: { failedFiles: ["bad.mov"] },
      loadedId: "draft_a",
    })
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
    const shared = { title: null, text: "shared text", url: null, files: [new File(["x"], "up.txt")] }

    const outcome = await saveShareToNewMessage("ws_a", shared).catch((err: unknown) => err)

    expect({
      accountChanged: outcome instanceof ShareAccountChangedError,
      drafts: await db.drafts.toArray(),
    }).toEqual({ accountChanged: true, drafts: [] })
  })
})
