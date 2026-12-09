import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, cleanup } from "@testing-library/react"
import { useDraftComposer } from "./use-draft-composer"
import * as useAttachmentsModule from "./use-attachments"
import * as currentUserHook from "./use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"
import { upsertLoadedDraft, clearLoadedDraft } from "./use-draft-message"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import { resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { resetApplyWindow } from "@/stores/apply-window"
import { readStagedDraft } from "@/lib/drafts/draft-staging"
import { db } from "@/db"
import type { JSONContent } from "@threahq/types"

const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

const workspaceId = "ws_double"
const draftKey = "board:reply:conv_1"

const LOCKED_SESSION = {
  status: "locked",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

function stubAttachments(snapshot: unknown[] = []) {
  vi.spyOn(useAttachmentsModule, "useAttachments").mockReturnValue({
    pendingAttachments: [],
    getPendingAttachmentsSnapshot: () => snapshot,
    fileInputRef: { current: null },
    handleFileSelect: vi.fn(),
    uploadFile: vi.fn(),
    removeAttachment: vi.fn(),
    cancelUpload: vi.fn(),
    uploadedIds: [],
    isUploading: false,
    isReserving: false,
    hasFailed: false,
    clear: vi.fn(),
    restore: vi.fn(),
    imageCount: 0,
  } as unknown as ReturnType<typeof useAttachmentsModule.useAttachments>)
}

function mountComposer() {
  return renderHook(() => useDraftComposer({ workspaceId, draftKey, scopeId: draftKey }))
}

async function recoverableBodies(): Promise<string[]> {
  const rows = await db.drafts.where("scope").equals(draftKey).toArray()
  const bodies = rows.map((row) => JSON.stringify(row.contentJson))
  const staged = readStagedDraft(workspaceId, draftKey)
  if (staged) bodies.push(JSON.stringify(staged.contentJson))
  return bodies
}

describe("two composers on one draft scope (board card + conversation panel)", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    resetApplyWindow()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    localStorage.clear()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
    stubAttachments()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it("keeps the second editor's unsent text recoverable after the first editor sends", async () => {
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("A"), attachments: [] })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    const panel = mountComposer()
    const card = mountComposer()
    expect(panel.result.current.content).toEqual(makeDoc("A"))
    expect(card.result.current.content).toEqual(makeDoc("A"))

    await act(async () => {
      card.result.current.handleContentChange(makeDoc("B"))
    })
    await act(async () => {
      await card.result.current.flushDraft()
    })

    expect(panel.result.current.content).toEqual(makeDoc("A"))
    await act(async () => {
      await panel.result.current.resolveDraft()
    })

    expect(card.result.current.content).toEqual(makeDoc("B"))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    card.unmount()

    await vi.waitFor(async () => {
      const bodies = await recoverableBodies()
      expect(bodies.some((body) => body.includes('"B"'))).toBe(true)
    })
  })

  it("does not resurrect the sender's own just-sent body", async () => {
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("A"), attachments: [] })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    const idleSibling = mountComposer()
    const sender = mountComposer()
    await act(async () => {
      sender.result.current.handleContentChange(makeDoc("A2"))
    })
    await act(async () => {
      sender.result.current.setContent({ type: "doc", content: [{ type: "paragraph" }] })
    })
    await act(async () => {
      await sender.result.current.resolveDraft()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0)
    expect(sender.result.current.content).toEqual({ type: "doc", content: [{ type: "paragraph" }] })
    expect(idleSibling.result.current.content).toEqual({ type: "doc", content: [{ type: "paragraph" }] })
  })

  it("leaves a draft deleted elsewhere deleted, even with two composers mounted", async () => {
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("A"), attachments: [] })
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    const panel = mountComposer()
    const card = mountComposer()
    await act(async () => {
      card.result.current.handleContentChange(makeDoc("B"))
    })

    await act(async () => {
      await clearLoadedDraft(workspaceId, draftKey)
    })
    await act(async () => {
      panel.rerender()
      card.rerender()
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0)
    expect(card.result.current.content).toEqual(makeDoc("B"))
  })
})
