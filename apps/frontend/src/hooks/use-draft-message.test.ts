import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import {
  useDraftMessage,
  upsertLoadedDraft,
  resolveLoadedDraft,
  clearLoadedDraft,
  stashLoadedDraft,
  restoreStashedDraftToComposer,
  purgeScopeDrafts,
  rescopeScopeDrafts,
} from "./use-draft-message"
import { readStagedDraft, stageDraftContent } from "@/lib/drafts/draft-staging"
import { getScopeResolveSeq, resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { ContextRefKinds, type JSONContent } from "@threahq/types"
import type { DraftContextRef } from "@/lib/context-bag/types"
import { db, type CachedDraft } from "@/db"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import * as currentUserHook from "./use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"
import * as sealDraft from "@/lib/crypto/seal-draft"
import { clearDecryptCache } from "@/lib/crypto/decrypt-cache"

const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }
const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : undefined }],
})

const workspaceId = "ws_123"
const draftKey = "stream:stream_456"

/** A locked E2E session — the default; the composer must not seal/decrypt. */
const LOCKED_SESSION = {
  status: "locked",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

/** Read back the single loaded draft for a scope (or undefined). */
async function loadedDraft(scope: string) {
  const id = (await db.composerLoaded.get([workspaceId, scope]))?.draftId ?? null
  return id ? db.drafts.get(id) : undefined
}

describe("useDraftMessage", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
    // The composer reads the viewer id + E2E session unconditionally now; default
    // them to "no viewer / locked" so the plaintext tests run without an
    // AuthProvider, and override per-test for the unlocked-E2E cases.
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("isLoaded state", () => {
    it("should surface the loaded draft's saved content once seeded", async () => {
      const savedContentJson = makeDoc("Hello world")
      await upsertLoadedDraft(workspaceId, draftKey, {
        contentJson: savedContentJson,
        attachments: [{ id: "attach_1", filename: "test.txt", mimeType: "text/plain", sizeBytes: 100 }],
      })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      expect(result.current.isLoaded).toBe(true)
      expect(result.current.contentJson).toEqual(savedContentJson)
      expect(result.current.attachments).toHaveLength(1)
      expect(result.current.attachments[0].filename).toBe("test.txt")
    })
  })

  describe("saveDraft", () => {
    it("while locked, never persists an E2E draft and purges plaintext on disk (E2EE-4)", async () => {
      // A plaintext draft written before the stream was encrypted...
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("secret"), attachments: [] })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, "stream_e2e_root"))

      await act(async () => {
        await result.current.saveDraft(makeDoc("secret plaintext"))
        result.current.saveDraftDebounced(makeDoc("more secret plaintext"))
        await result.current.addAttachment({ id: "att_1", filename: "f", mimeType: "text/plain", sizeBytes: 1 })
      })

      // ...is purged on mount, and nothing new persists while the session is locked.
      await waitFor(async () => expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0))
      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
    })

    it("cancels a debounced plaintext save when the stream becomes encrypted mid-flight (E2EE-4 race)", async () => {
      const { result, rerender } = renderHook(
        ({ e2e }: { e2e: string | undefined }) => useDraftMessage(workspaceId, draftKey, e2e),
        {
          initialProps: { e2e: undefined as string | undefined },
        }
      )

      act(() => {
        result.current.saveDraftDebounced(makeDoc("typed before the stream was encrypted"))
      })
      rerender({ e2e: "stream_e2e_root" })

      // Past the debounce window: the in-flight save reads the live (now encrypted,
      // locked) gate and must NOT persist plaintext.
      await new Promise((r) => setTimeout(r, 700))
      expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0)
    })

    it("should delete the loaded draft when content is empty and no attachments", async () => {
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("something"), attachments: [] })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await result.current.saveDraft(EMPTY_DOC)
      })

      expect(await loadedDraft(draftKey)).toBeUndefined()
      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
    })

    it("should preserve existing contextRefs sidecar when saving content (regression: typing wiped the chip)", async () => {
      const existingRefs: DraftContextRef[] = [
        {
          refKind: ContextRefKinds.THREAD,
          streamId: "stream_src",
          conversationId: null,
          fromMessageId: null,
          toMessageId: null,
          originMessageId: null,
          status: "ready",
          fingerprint: null,
          errorMessage: null,
        },
      ]
      await upsertLoadedDraft(workspaceId, draftKey, {
        contentJson: EMPTY_DOC,
        attachments: [],
        contextRefs: existingRefs,
      })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const updatedContent = makeDoc("user is typing")

      await act(async () => {
        await result.current.saveDraft(updatedContent)
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted).toMatchObject({ contentJson: updatedContent, attachments: [], contextRefs: existingRefs })
    })
  })

  describe("saveDraftDebounced", () => {
    it("should debounce saves, persisting only the last value", async () => {
      const putSpy = vi.spyOn(db.drafts, "put")
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const thirdContent = makeDoc("Third")

      act(() => {
        result.current.saveDraftDebounced(makeDoc("First"))
        result.current.saveDraftDebounced(makeDoc("Second"))
        result.current.saveDraftDebounced(thirdContent)
      })

      expect(putSpy).not.toHaveBeenCalled()

      await waitFor(() => expect(putSpy).toHaveBeenCalledTimes(1))
      const persisted = await loadedDraft(draftKey)
      expect(persisted?.contentJson).toEqual(thirdContent)
    })

    it("persists an armed save when the composer unmounts inside the debounce window", async () => {
      // Dropping it was silent loss: the tail lived only in the staging buffer,
      // which is recovered at the next workspace load — until then the row, the
      // previews reading it, and the server all showed the older body.
      const { result, unmount } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const tail = makeDoc("Typed then left")

      act(() => result.current.saveDraftDebounced(tail))
      unmount()

      await waitFor(async () => expect((await loadedDraft(draftKey))?.contentJson).toEqual(tail))
    })
  })

  describe("addAttachment", () => {
    it("does not mint another detached row for a file a sibling draft already holds", async () => {
      // The per-row duplicate check looks at a row that does not exist yet, so
      // only a scope-wide look can stop the persistence effect's re-run (it
      // fires per upload tick) from minting a fresh copy every time.
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("typed"), attachments: [] })
      const attachment = { id: "attach_a", filename: "a.png", mimeType: "image/png", sizeBytes: 1 }
      const contentDraftIdRef = { current: null as string | null }
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

      await act(async () => {
        await result.current.addAttachment(attachment)
      })
      // The composer loses its identity again (a remount, a pointer flicker) and
      // the effect re-fires with the same uploaded file.
      contentDraftIdRef.current = null
      await act(async () => {
        await result.current.addAttachment(attachment)
      })

      const rows = await db.drafts.where("[workspaceId+scope]").equals([workspaceId, draftKey]).toArray()
      expect(rows).toHaveLength(2)
    })
  })

  describe("removeAttachment", () => {
    it("should delete the draft when removing the last attachment and content is empty", async () => {
      const attachment = { id: "attach_1", filename: "file.txt", mimeType: "text/plain", sizeBytes: 50 }
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: EMPTY_DOC, attachments: [attachment] })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await result.current.removeAttachment("attach_1")
      })

      expect(await loadedDraft(draftKey)).toBeUndefined()
    })
  })

  describe("resolveDraft", () => {
    it("removes the loaded draft locally and enqueues a CAS resolve for a confirmed draft", async () => {
      await db.pendingOperations.clear()
      // A draft the server has already confirmed at version 2.
      await db.drafts.put({
        id: "draft_confirmed",
        workspaceId,
        scope: draftKey,
        contentJson: makeDoc("sent"),
        attachments: [],
        baseVersion: 2,
        clientUpdatedAt: Date.now(),
      })
      await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_confirmed" })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      await act(async () => {
        await result.current.resolveDraft()
      })

      expect(await db.drafts.get("draft_confirmed")).toBeUndefined()
      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
      const resolves = await db.pendingOperations.where("type").equals("resolve_draft").toArray()
      expect(resolves).toHaveLength(1)
      expect(resolves[0]?.payload).toMatchObject({ draftId: "draft_confirmed", expectedVersion: 2 })
    })

    it("a stale debounced save (started before resolve-on-send) does NOT resurrect the draft", async () => {
      // The exact production race: the user's last keystroke armed a debounced
      // save which captured the scope's resolve seq; the send tears the draft down
      // (resolveLoadedDraft bumps the seq), then the stale save fires with the
      // just-sent content. The create branch sees the advanced seq and drops it —
      // without that, it re-creates the draft + pointer and the editor refills.
      await db.drafts.put({
        id: "draft_confirmed",
        workspaceId,
        scope: draftKey,
        contentJson: makeDoc("sent message"),
        attachments: [],
        baseVersion: 2,
        clientUpdatedAt: Date.now(),
      })
      await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_confirmed" })

      const observedResolveSeq = getScopeResolveSeq(workspaceId, draftKey) // captured when the save began
      await resolveLoadedDraft(workspaceId, draftKey)
      // Stale save fires (its keystroke predates the send): no loaded pointer now,
      // so this takes the create path — which the guard must refuse.
      await upsertLoadedDraft(
        workspaceId,
        draftKey,
        { contentJson: makeDoc("sent message"), attachments: [] },
        undefined,
        { observedResolveSeq }
      )

      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
      const scoped = (await db.drafts.toArray()).filter((d) => d.scope === draftKey)
      expect(scoped).toHaveLength(0)
    })

    it("allows a fresh save started AFTER the send to create a new draft", async () => {
      await db.drafts.put({
        id: "draft_confirmed",
        workspaceId,
        scope: draftKey,
        contentJson: makeDoc("sent message"),
        attachments: [],
        baseVersion: 2,
        clientUpdatedAt: Date.now(),
      })
      await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_confirmed" })

      await resolveLoadedDraft(workspaceId, draftKey)
      // The user types a new message: this save begins AFTER the resolve, so it
      // observes the already-advanced seq and is not treated as stale.
      const observedResolveSeq = getScopeResolveSeq(workspaceId, draftKey)
      await upsertLoadedDraft(
        workspaceId,
        draftKey,
        { contentJson: makeDoc("a different message"), attachments: [] },
        undefined,
        { observedResolveSeq }
      )

      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeDefined()
    })

    it("a save queued behind another before the send does NOT resurrect the draft when it finally runs", async () => {
      // Under a slow write chain a keystroke's save can still be waiting when the
      // send resolves the scope. It was issued for pre-send content, so it is
      // stale however late it starts.
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      await act(async () => {
        const inFlight = result.current.saveDraft(makeDoc("Fi"))
        const queued = result.current.saveDraft(makeDoc("First m"))
        await result.current.resolveDraft()
        await Promise.all([inFlight, queued])
      })

      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
      expect((await db.drafts.toArray()).filter((d) => d.scope === draftKey)).toEqual([])

      // The dropped saves left no identity behind: the next message saves normally.
      await act(async () => {
        await result.current.saveDraft(makeDoc("next message"))
      })
      expect((await loadedDraft(draftKey))?.contentJson).toEqual(makeDoc("next message"))
    })

    it("an attachment add queued before the send does NOT bring the sent file back when it finally runs", async () => {
      // The composer re-adds an uploading file on every progress tick; one of
      // those adds can still be queued when the send that carried the file
      // resolves the scope.
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const attachment = { id: "attach_sent", filename: "sent.png", mimeType: "image/png", sizeBytes: 100 }
      await act(async () => {
        const inFlight = result.current.addAttachment(attachment)
        const queued = result.current.addAttachment(attachment)
        await result.current.resolveDraft()
        await Promise.all([inFlight, queued])
      })

      expect({
        pointer: await db.composerLoaded.get([workspaceId, draftKey]),
        rows: (await db.drafts.toArray()).filter((d) => d.scope === draftKey),
      }).toEqual({ pointer: undefined, rows: [] })
    })
  })

  describe("E2E drafts (unlocked session)", () => {
    const e2eStreamId = "stream_e2e_root"
    const unlockedSession = {
      status: "unlocked",
      keyId: "ek_test",
      publicKey: null,
      privateKey: {} as CryptoKey,
      deviceTrusted: true,
      error: null,
    } as ReturnType<typeof e2eSessionStore.useE2eSession>

    beforeEach(() => {
      clearDecryptCache()
      vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue("user_1")
      vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(unlockedSession)
    })

    /** Persist a sealed (E2E) draft loaded into the composer for the scope. */
    async function putSealedLoaded(id: string) {
      await db.drafts.put({
        id,
        workspaceId,
        scope: draftKey,
        contentJson: EMPTY_DOC,
        attachments: [],
        ciphertext: "ct_sealed",
        envelope: { v: 2 },
        e2eVersion: 2,
        baseVersion: 1,
        clientUpdatedAt: Date.now(),
      })
      await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: id })
      await seedDraftCacheFromIdb(workspaceId)
    }

    it("seals the body and persists ciphertext only — never plaintext at rest (E2EE-4)", async () => {
      const sealSpy = vi.spyOn(sealDraft, "sealDraftContent").mockResolvedValue({
        ciphertext: "ct_sealed",
        envelope: { v: 2 },
        e2eVersion: 2,
        contentMarkdown: "top secret",
        attachmentRefs: [],
      })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

      await act(async () => {
        await result.current.saveDraft(makeDoc("top secret"))
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted).toMatchObject({ ciphertext: "ct_sealed", e2eVersion: 2 })
      // The plaintext body never lands on disk — only the empty placeholder does.
      expect(persisted?.contentJson).toEqual(EMPTY_DOC)
      expect(sealSpy).toHaveBeenCalledWith(
        expect.objectContaining({ senderId: "user_1", streamId: e2eStreamId, contentJson: makeDoc("top secret") })
      )
      // And it is queued to roam to the author's other devices.
      expect(await db.pendingOperations.where("type").equals("upsert_draft").count()).toBe(1)
    })

    it("should show the latest sealed body on remount when an E2E draft is edited twice", async () => {
      vi.spyOn(sealDraft, "sealDraftContent").mockResolvedValue({
        ciphertext: "ct_sealed",
        envelope: { v: 2 },
        e2eVersion: 2,
        contentMarkdown: "",
        attachmentRefs: [],
      })

      const first = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
      await act(async () => {
        await first.result.current.saveDraft(makeDoc("first edit"))
      })
      await act(async () => {
        await first.result.current.saveDraft(makeDoc("second edit"))
      })
      first.unmount()

      const remounted = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
      await waitFor(() => expect(remounted.result.current.isLoaded).toBe(true))
      expect(remounted.result.current.contentJson).toEqual(makeDoc("second edit"))
    })

    it("reports a locked sealed draft as empty (not stuck), without losing the row", async () => {
      vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
      await putSealedLoaded("draft_sealed")

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

      await waitFor(() => expect(result.current.isLoaded).toBe(true))
      expect(result.current.isDecrypting).toBe(false)
      expect(result.current.contentJson).toEqual(EMPTY_DOC)
      // The sealed row is kept (only plaintext rows are purged) so it decrypts on unlock.
      expect(await db.drafts.get("draft_sealed")).toBeDefined()
    })

    // Stage 4d — attachments roam sealed inside the body's ciphertext.
    describe("attachments (Stage 4d)", () => {
      const ref = (id: string, filename: string, sizeBytes: number) => ({
        attachmentId: id,
        key: "AAAA",
        iv: "BBBB",
        filename,
        mimeType: "text/plain",
        sizeBytes,
      })
      const sealMock = (attachmentRefs: ReturnType<typeof ref>[] = []) =>
        vi.spyOn(sealDraft, "sealDraftContent").mockResolvedValue({
          ciphertext: "ct",
          envelope: { v: 2 },
          e2eVersion: 2,
          contentMarkdown: "body",
          attachmentRefs,
        })

      it("seals the attachment ids into the body (passes attachmentIds to the seal, never at rest)", async () => {
        const sealSpy = sealMock()
        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
        const attachment = { id: "att_1", filename: "f.txt", mimeType: "text/plain", sizeBytes: 10 }

        await act(async () => {
          await result.current.saveDraft(makeDoc("body"), [attachment])
        })

        expect(sealSpy).toHaveBeenCalledWith(expect.objectContaining({ attachmentIds: ["att_1"] }))
        // E2EE-4: the plaintext attachment linkage never lands on disk.
        const persisted = await loadedDraft(draftKey)
        expect(persisted?.attachments).toEqual([])
      })

      it("should keep sealed attachments when an E2E content-only save follows addAttachment", async () => {
        const sealSpy = sealMock([ref("att_1", "f.txt", 10)])
        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

        await act(async () => {
          await result.current.addAttachment({ id: "att_1", filename: "f.txt", mimeType: "text/plain", sizeBytes: 10 })
        })
        await act(async () => {
          await result.current.saveDraft(makeDoc("typing"))
        })

        expect(sealSpy.mock.calls.map(([args]) => args.attachmentIds)).toEqual([["att_1"], ["att_1"]])
      })

      it("does not persist an attachment while the session is locked (E2EE-4)", async () => {
        vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
        const sealSpy = vi.spyOn(sealDraft, "sealDraftContent")

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

        await act(async () => {
          await result.current.addAttachment({ id: "att_x", filename: "x", mimeType: "text/plain", sizeBytes: 1 })
        })

        expect(sealSpy).not.toHaveBeenCalled()
        expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0)
      })
    })
  })
})

describe("draft staging (synchronous reload safety)", () => {
  const UNLOCKED_SESSION = {
    status: "unlocked",
    keyId: "ek_test",
    publicKey: null,
    privateKey: {} as CryptoKey,
    deviceTrusted: true,
    error: null,
  } as ReturnType<typeof e2eSessionStore.useE2eSession>

  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    localStorage.clear()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue(null)
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("stages a plaintext keystroke synchronously, before the debounce reaches IDB", async () => {
    const { result, unmount } = renderHook(() => useDraftMessage(workspaceId, draftKey))
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    act(() => {
      result.current.saveDraftDebounced(makeDoc("typed fast"))
    })

    // The synchronous stage has happened even though the 500ms debounce has not —
    // this is the content a same-tick reload would otherwise lose.
    expect(readStagedDraft(workspaceId, draftKey)?.contentJson).toEqual(makeDoc("typed fast"))
    // IDB is still empty until the debounce fires.
    expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0)

    unmount()
  })

  it("never stages an E2E keystroke (no plaintext at rest, E2EE-4)", async () => {
    vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue("user_1")
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(UNLOCKED_SESSION)

    const { result, unmount } = renderHook(() => useDraftMessage(workspaceId, draftKey, "stream_e2e_root"))
    await act(async () => {
      await seedDraftCacheFromIdb(workspaceId)
    })

    act(() => {
      result.current.saveDraftDebounced(makeDoc("secret"))
    })

    expect(readStagedDraft(workspaceId, draftKey)).toBeNull()
    unmount()
  })

  it("clears the staging buffer on send (resolveLoadedDraft) so sent content can't be recovered", async () => {
    await db.drafts.put({
      id: "draft_sent",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("sent message"),
      attachments: [],
      baseVersion: 2,
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_sent" })
    stageDraftContent(workspaceId, draftKey, makeDoc("sent message"))

    await resolveLoadedDraft(workspaceId, draftKey)

    expect(readStagedDraft(workspaceId, draftKey)).toBeNull()
  })

  it("clears the staging buffer on stash-restore so a reload can't overwrite the restored draft", async () => {
    // Loaded draft A (with staged keystrokes) plus a separate stash entry B.
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("draft A"), attachments: [] })
    await db.drafts.put({
      id: "draft_B",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("draft B"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    stageDraftContent(workspaceId, draftKey, makeDoc("draft A edited"))

    await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_B")

    // The swapped-out draft's buffer is gone, so reconcile can't apply it over B.
    expect(readStagedDraft(workspaceId, draftKey)).toBeNull()
  })

  const otherScope = "board:reply:conv_staging"
  it.each([
    { op: "discarded", run: () => clearLoadedDraft(workspaceId, draftKey), expected: { [draftKey]: null } },
    { op: "stashed", run: () => stashLoadedDraft(workspaceId, draftKey), expected: { [draftKey]: null } },
    {
      op: "taken over",
      run: () => restoreStashedDraftToComposer(workspaceId, otherScope, "draft_S"),
      expected: { [draftKey]: null },
    },
    {
      op: "rescoped",
      run: () => rescopeScopeDrafts(workspaceId, draftKey, otherScope),
      expected: { [draftKey]: null, [otherScope]: makeDoc("staged keystrokes") },
    },
  ])("should clear the staging buffer when the loaded draft is $op", async ({ run, expected }) => {
    await db.drafts.put({
      id: "draft_S",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("saved body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_S" })
    await seedDraftCacheFromIdb(workspaceId)
    stageDraftContent(workspaceId, draftKey, makeDoc("staged keystrokes"))

    await run()

    const staged = Object.fromEntries(
      Object.keys(expected).map((scope) => [scope, readStagedDraft(workspaceId, scope)?.contentJson ?? null])
    )
    expect(staged).toEqual(expected)
  })

  it("should not recreate a purged draft when a save that began before purgeScopeDrafts lands after it", async () => {
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("typed"), attachments: [] })
    const observedResolveSeq = getScopeResolveSeq(workspaceId, draftKey)

    await purgeScopeDrafts(workspaceId, draftKey)
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("typed more"), attachments: [] }, undefined, {
      observedResolveSeq,
    })

    expect({
      drafts: await db.drafts.where("scope").equals(draftKey).count(),
      pointer: await db.composerLoaded.get([workspaceId, draftKey]),
    }).toEqual({ drafts: 0, pointer: undefined })
  })
})

describe("upsertLoadedDraft — save races the sync engine (in-transaction revalidation)", () => {
  const sealContext = { senderId: "user_1", streamId: "stream_e2e_root" }
  const sealedPayload = {
    ciphertext: "ct_sealed",
    envelope: { v: 2 },
    e2eVersion: 2,
    contentMarkdown: "typed",
    attachmentRefs: [],
  }

  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.pendingOperations.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function putLoaded(id: string, baseVersion: number) {
    await db.drafts.put({
      id,
      workspaceId,
      scope: draftKey,
      contentJson: EMPTY_DOC,
      attachments: [],
      ciphertext: "ct_old",
      envelope: { v: 2 },
      e2eVersion: 2,
      baseVersion,
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: id })
  }

  it("retargets to the migrated id when a split ack moves the draft mid-save (no old-id resurrection)", async () => {
    await putLoaded("draft_old", 1)
    // The seal is the save's awaited gap; a split ack migrating the id lands
    // exactly there. The save must NOT write the pre-migration id back (that
    // row would re-push, re-split server-side, and breed duplicates) — it
    // retries against the new identity.
    const { migrateLocalDraftId } = await import("@/sync/draft-sync")
    let firstCall = true
    vi.spyOn(sealDraft, "sealDraftContent").mockImplementation(async () => {
      if (firstCall) {
        firstCall = false
        const current = await db.drafts.get("draft_old")
        await migrateLocalDraftId(workspaceId, "draft_old", { ...current!, id: "draft_new", baseVersion: 5 })
      }
      return sealedPayload
    })

    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("typed"), attachments: [] }, sealContext)

    expect(await db.drafts.get("draft_old")).toBeUndefined()
    const migrated = await db.drafts.get("draft_new")
    // The save landed on the migrated row, preserving its post-split basis.
    expect(migrated).toMatchObject({ ciphertext: "ct_sealed", baseVersion: 5 })
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_new")
    const ops = await db.pendingOperations.where("type").equals("upsert_draft").toArray()
    expect(ops.map((op) => op.payload.draftId)).toEqual(["draft_new"])
  })

  it("keeps a baseVersion advanced by a push ack mid-save (stale basis would split the next push)", async () => {
    await putLoaded("draft_x", 1)
    let firstCall = true
    vi.spyOn(sealDraft, "sealDraftContent").mockImplementation(async () => {
      if (firstCall) {
        firstCall = false
        // A push ack confirms version 7 while the save is sealing.
        const current = await db.drafts.get("draft_x")
        await db.drafts.put({ ...current!, baseVersion: 7 })
      }
      return sealedPayload
    })

    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("typed"), attachments: [] }, sealContext)

    // The freshly confirmed basis survives the save; writing the stale 1 back
    // would make the next push CAS against an old version and split.
    expect((await db.drafts.get("draft_x"))?.baseVersion).toBe(7)
  })
})

describe("upsertLoadedDraft — identity-addressed saves (repoint safety)", () => {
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

  /** Two drafts on one scope, the pointer parked on X. */
  async function seedXY() {
    await db.drafts.put({
      id: "draft_X",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("X body"),
      attachments: [],
      baseVersion: 3,
      clientUpdatedAt: Date.now(),
    })
    await db.drafts.put({
      id: "draft_Y",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("Y body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_X" })
    await seedDraftCacheFromIdb(workspaceId)
  }

  it("writes the expected row (not the pointer's) when the pointer moved off it", async () => {
    await seedXY()
    await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_Y")

    await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("late keystrokes"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_X" }
    )

    expect((await db.drafts.get("draft_X"))?.contentJson).toEqual(makeDoc("late keystrokes"))
    expect((await db.drafts.get("draft_Y"))?.contentJson).toEqual(makeDoc("Y body"))
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
  })

  it("DROPS a save whose named row was deleted — no resurrection", async () => {
    await seedXY()
    await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_Y")
    await db.drafts.delete("draft_X")
    const rowsBefore = (await db.drafts.toArray()).map((row) => row.id).sort()

    const created = await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("orphaned keystrokes"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_X" }
    )

    // A named, gone, un-migrated row was DELETED; a late save must not bring it
    // (or a fork of it) back. Only a just-minted detached id may create.
    expect(created).toBeNull()
    expect((await db.drafts.toArray()).map((row) => row.id).sort()).toEqual(rowsBefore)
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
    expect((await db.drafts.get("draft_Y"))?.contentJson).toEqual(makeDoc("Y body"))
  })

  it("a debounced save landing after a repoint writes its own row, not the new pointer's", async () => {
    await seedXY()
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    act(() => {
      result.current.saveDraftDebounced(makeDoc("typed into X"))
    })
    await act(async () => {
      await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_Y")
      contentDraftIdRef.current = "draft_Y"
    })
    // Poll for the debounced write instead of sleeping a fixed margin — a slow
    // runner firing the 500 ms timer late must not race the assertion.
    await vi.waitFor(async () => {
      expect((await db.drafts.get("draft_X"))?.contentJson).toEqual(makeDoc("typed into X"))
    })
    expect((await db.drafts.get("draft_Y"))?.contentJson).toEqual(makeDoc("Y body"))
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
    // The stale save spoke for a superseded row, so it must not repoint the ref.
    expect(contentDraftIdRef.current).toBe("draft_Y")
  })

  it("a debounced save follows an id migration instead of forking the draft", async () => {
    // A split ack re-keys X → X2 while the debounce is armed with X. The save
    // must land on X2 (the same draft, new id), not create a third row.
    await seedXY()
    const { migrateLocalDraftId } = await import("@/sync/draft-sync")
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    act(() => {
      result.current.saveDraftDebounced(makeDoc("typed into X"))
    })
    await act(async () => {
      const live = await db.drafts.get("draft_X")
      await migrateLocalDraftId(workspaceId, "draft_X", { ...live!, id: "draft_X2", baseVersion: 9 })
      contentDraftIdRef.current = "draft_X2"
    })
    await vi.waitFor(async () => {
      expect((await db.drafts.get("draft_X2"))?.contentJson).toEqual(makeDoc("typed into X"))
    })
    expect(await db.drafts.get("draft_X")).toBeUndefined()
    // X2 and Y only — a forked third row is the bug this closes.
    expect((await db.drafts.toArray()).map((row) => row.id).sort()).toEqual(["draft_X2", "draft_Y"])
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_X2")
  })

  it("seals into the expected row when the pointer moved off it (E2E path)", async () => {
    await db.drafts.put({
      id: "draft_X",
      workspaceId,
      scope: draftKey,
      contentJson: EMPTY_DOC,
      attachments: [],
      ciphertext: "ct_X_old",
      envelope: { v: 2 },
      e2eVersion: 2,
      baseVersion: 4,
      clientUpdatedAt: Date.now(),
    })
    await db.drafts.put({
      id: "draft_Y",
      workspaceId,
      scope: draftKey,
      contentJson: EMPTY_DOC,
      attachments: [],
      ciphertext: "ct_Y",
      envelope: { v: 2 },
      e2eVersion: 2,
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_Y" })
    await seedDraftCacheFromIdb(workspaceId)
    vi.spyOn(sealDraft, "sealDraftContent").mockResolvedValue({
      ciphertext: "ct_X_new",
      envelope: { v: 2 },
      e2eVersion: 2,
      contentMarkdown: "late sealed keystrokes",
      attachmentRefs: [],
    } as unknown as Awaited<ReturnType<typeof sealDraft.sealDraftContent>>)

    await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("late sealed keystrokes"), attachments: [] },
      { senderId: "user_1", streamId: "stream_e2e_root" },
      { expectedDraftId: "draft_X" }
    )

    expect(await db.drafts.get("draft_X")).toMatchObject({ ciphertext: "ct_X_new", baseVersion: 4 })
    expect((await db.drafts.get("draft_Y"))?.ciphertext).toBe("ct_Y")
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
  })
})

describe("take-over (chunk 2) — a restore detaches every other holder; only divergent edits split", () => {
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

  const otherScope = "board:reply:conv_take"

  it("restoreStashedDraftToComposer detaches every other scope's pointer at the draft", async () => {
    await db.drafts.put({
      id: "draft_T",
      workspaceId,
      scope: otherScope,
      contentJson: makeDoc("taken body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: otherScope, workspaceId, draftId: "draft_T" })
    await seedDraftCacheFromIdb(workspaceId)

    await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_T")

    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_T")
    expect(await db.composerLoaded.get([workspaceId, otherScope])).toBeUndefined()
    expect((await db.drafts.get("draft_T"))?.contentJson).toEqual(makeDoc("taken body"))
  })

  it("splits a divergent identity-addressed save for a row another scope now holds", async () => {
    await db.drafts.put({
      id: "draft_T",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("original body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_T" })
    await seedDraftCacheFromIdb(workspaceId)
    // Another surface takes the draft (pointer moves to its scope, ours detached).
    await restoreStashedDraftToComposer(workspaceId, otherScope, "draft_T")

    const saved = await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("displaced keystrokes"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_T" }
    )

    // Fresh row under the old scope; the taken row's body is untouched and the
    // taker's pointer still references it. (The foreign->forceCreate path is a
    // SPLIT, never a drop — non-null by contract.)
    expect(saved).not.toBeNull()
    expect(saved!.id).not.toBe("draft_T")
    expect(saved!.scope).toBe(draftKey)
    expect((await db.drafts.get(saved!.id))?.contentJson).toEqual(makeDoc("displaced keystrokes"))
    expect((await db.drafts.get("draft_T"))?.contentJson).toEqual(makeDoc("original body"))
    expect((await db.composerLoaded.get([workspaceId, otherScope]))?.draftId).toBe("draft_T")
    // Our scope's pointer was freed by the take-over, so the split claims it.
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(saved!.id)
  })

  it("should not split an identity-addressed save when another scope holds the row with identical content", async () => {
    await db.drafts.put({
      id: "draft_T",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("same body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_T" })
    await seedDraftCacheFromIdb(workspaceId)
    await restoreStashedDraftToComposer(workspaceId, otherScope, "draft_T")

    const saved = await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("same body"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_T" }
    )

    expect({
      savedId: saved?.id,
      draftIds: (await db.drafts.where("workspaceId").equals(workspaceId).toArray()).map((d) => d.id),
    }).toEqual({ savedId: "draft_T", draftIds: ["draft_T"] })
  })
})

describe("take-over aftermath — the displaced composer can neither delete nor overwrite the taken draft", () => {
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

  const otherScope = "board:reply:conv_aftermath"

  it("an empty identity save after a take-over leaves the taken row alone (delete-path foreign guard)", async () => {
    await db.drafts.put({
      id: "draft_D",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("taken body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_D" })
    await seedDraftCacheFromIdb(workspaceId)
    // Another surface takes D; the victim scope's pointer is detached.
    await restoreStashedDraftToComposer(workspaceId, otherScope, "draft_D")

    // The victim composer empties its editor; its armed save still speaks for D.
    await clearLoadedDraft(workspaceId, draftKey, "draft_D")

    expect((await db.drafts.get("draft_D"))?.contentJson).toEqual(makeDoc("taken body"))
    expect((await db.composerLoaded.get([workspaceId, otherScope]))?.draftId).toBe("draft_D")
    expect(await db.pendingOperations.where("workspaceId").equals(workspaceId).count()).toBe(0)
  })

  it("a null-identity save under a foreign pointer detaches to a fresh row instead of writing the pointed-at draft", async () => {
    await db.drafts.put({
      id: "draft_Y",
      workspaceId,
      scope: draftKey,
      contentJson: makeDoc("Y body"),
      attachments: [],
      clientUpdatedAt: Date.now(),
    })
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_Y" })
    await seedDraftCacheFromIdb(workspaceId)

    // A composer with an identity ref (strict protocol) whose content never
    // hydrated from Y — the ref is null while the pointer references Y.
    const contentDraftIdRef = { current: null as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    let saved: Awaited<ReturnType<typeof result.current.saveDraft>> = null
    await act(async () => {
      saved = await result.current.saveDraft(makeDoc("orphan fragment"))
    })

    expect(saved).not.toBeNull()
    expect(saved!.id).not.toBe("draft_Y")
    expect((await db.drafts.get("draft_Y"))?.contentJson).toEqual(makeDoc("Y body"))
    expect((await db.drafts.get(saved!.id))?.contentJson).toEqual(makeDoc("orphan fragment"))
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
  })
})

describe("write serialization — concurrent typing saves never fork", () => {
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

  it("two overlapping null-identity saves land in ONE row (the stray-prefix repro)", async () => {
    await seedDraftCacheFromIdb(workspaceId)
    const contentDraftIdRef = { current: null as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    // Both fired before either resolves — the frozen-main-thread burst where two
    // queued debounce timers run back-to-back. Unserialized IN A REAL BROWSER,
    // save 2 reads a null identity against save 1's freshly-claimed pointer,
    // misreads it as foreign, and mints a detached prefix row that survives the
    // send. NOTE: fake-indexeddb's tighter txn timing lets the conflict-retry
    // path merge these even without the write chain, so this test is a
    // regression canary for the one-row outcome, NOT a proof of the chain — the
    // chain's proof is the browser journey (5/5 clean runs vs ~50% stray).
    let p1: Promise<unknown>
    let p2: Promise<unknown>
    await act(async () => {
      p1 = result.current.saveDraft(makeDoc("Sh"), undefined, null)
      p2 = result.current.saveDraft(makeDoc("Should we ship"), undefined, null)
      await Promise.all([p1!, p2!])
    })

    const rows = await db.drafts.toArray()
    expect(rows.map((row) => row.contentJson)).toEqual([makeDoc("Should we ship")])
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(rows[0].id)
  })

  it("should land every file in one draft when several addAttachment calls arm before the first create resolves", async () => {
    await seedDraftCacheFromIdb(workspaceId)
    const contentDraftIdRef = { current: null as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))
    const file = (id: string) => ({ id, filename: `${id}.txt`, mimeType: "text/plain", sizeBytes: 1 })

    await act(async () => {
      await Promise.all([
        result.current.addAttachment(file("att_1")),
        result.current.addAttachment(file("att_2")),
        result.current.addAttachment(file("att_3")),
        result.current.removeAttachment("att_2"),
      ])
    })

    const rows = await db.drafts.toArray()
    expect(rows.map((row) => row.attachments.map((a) => a.id))).toEqual([["att_1", "att_3"]])
  })
})

describe("composer pointers are per workspace (the same scope in two workspaces)", () => {
  const wsA = "ws_a"
  const wsB = "ws_b"
  const sharedScope = "stream:stream_1"
  const hostScope = "board:reply:conv_1"

  function draftRow(id: string, workspace: string, scope: string): CachedDraft {
    return {
      id,
      workspaceId: workspace,
      scope,
      contentJson: makeDoc(`${id} body`),
      attachments: [],
      clientUpdatedAt: 1000,
    }
  }

  const draftA = draftRow("draft_a", wsA, sharedScope)
  const draftB = draftRow("draft_b", wsB, sharedScope)

  async function seed(opts: {
    drafts: CachedDraft[]
    pointers: Array<[workspace: string, scope: string, id: string]>
  }) {
    await db.drafts.bulkPut(opts.drafts)
    await db.composerLoaded.bulkPut(
      opts.pointers.map(([workspaceId, scope, draftId]) => ({ scope, workspaceId, draftId }))
    )
    await seedDraftCacheFromIdb(wsA)
  }

  async function seedPair(scope: string) {
    await seed({
      drafts: [draftRow("draft_a", wsA, scope), draftRow("draft_b", wsB, scope)],
      pointers: [
        [wsA, scope, "draft_a"],
        [wsB, scope, "draft_b"],
      ],
    })
  }

  async function stateOf(workspace: string) {
    return {
      pointers: await db.composerLoaded.where("workspaceId").equals(workspace).toArray(),
      drafts: (await db.drafts.toArray()).filter((row) => row.workspaceId === workspace),
      targets: await db.composerTarget.where("workspaceId").equals(workspace).toArray(),
    }
  }

  const untouchedB = {
    pointers: [{ scope: sharedScope, workspaceId: wsB, draftId: "draft_b" }],
    drafts: [draftB],
    targets: [],
  }

  beforeEach(async () => {
    vi.restoreAllMocks()
    resetDraftStoreCache()
    resetDraftResolutionGuard()
    await db.drafts.clear()
    await db.composerLoaded.clear()
    await db.composerTarget.clear()
    await db.pendingOperations.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should create its own draft and pointer when saving while only the other workspace has one", async () => {
    await seed({ drafts: [draftB], pointers: [[wsB, sharedScope, "draft_b"]] })

    const saved = await upsertLoadedDraft(wsA, sharedScope, { contentJson: makeDoc("typed in a"), attachments: [] })

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: {
        pointers: [{ scope: sharedScope, workspaceId: wsA, draftId: saved.id }],
        drafts: [
          expect.objectContaining({
            id: saved.id,
            workspaceId: wsA,
            scope: sharedScope,
            contentJson: makeDoc("typed in a"),
          }),
        ],
        targets: [],
      },
      b: untouchedB,
    })
  })

  it("should detach only its own pointer when stashing", async () => {
    await seedPair(sharedScope)

    const stashed = await stashLoadedDraft(wsA, sharedScope)

    expect({ stashed, a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      stashed: "draft_a",
      a: { pointers: [], drafts: [{ ...draftA, stashedAt: expect.any(Number) }], targets: [] },
      b: untouchedB,
    })
  })

  it("should clear every pointer in its own workspace that names the discarded draft and none in the other", async () => {
    await seed({
      drafts: [draftA, draftB],
      pointers: [
        [wsA, sharedScope, "draft_a"],
        [wsA, hostScope, "draft_a"],
        [wsB, sharedScope, "draft_b"],
        [wsB, hostScope, "draft_b"],
      ],
    })

    await clearLoadedDraft(wsA, sharedScope)

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: { pointers: [], drafts: [], targets: [] },
      b: {
        pointers: [
          { scope: hostScope, workspaceId: wsB, draftId: "draft_b" },
          { scope: sharedScope, workspaceId: wsB, draftId: "draft_b" },
        ],
        drafts: [draftB],
        targets: [],
      },
    })
  })

  it("should take over only within its own workspace when restoring a draft held by another scope", async () => {
    await seedPair(hostScope)

    const restored = await restoreStashedDraftToComposer(wsA, sharedScope, "draft_a")

    expect({ restored, a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      restored: true,
      a: {
        pointers: [{ scope: sharedScope, workspaceId: wsA, draftId: "draft_a" }],
        drafts: [draftRow("draft_a", wsA, hostScope)],
        targets: [],
      },
      b: {
        pointers: [{ scope: hostScope, workspaceId: wsB, draftId: "draft_b" }],
        drafts: [draftRow("draft_b", wsB, hostScope)],
        targets: [],
      },
    })
  })
})
