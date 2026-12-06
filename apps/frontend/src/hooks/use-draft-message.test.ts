import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import {
  useDraftMessage,
  getDraftMessageKey,
  upsertLoadedDraft,
  resolveLoadedDraft,
  clearLoadedDraft,
  stashLoadedDraft,
  restoreStashedDraftToComposer,
  purgeScopeDrafts,
  purgePlaintextScopeDrafts,
  relocateLoadedDraft,
} from "./use-draft-message"
import { readStagedDraft, stageDraftContent } from "@/lib/drafts/draft-staging"
import { getScopeResolveSeq, resetDraftResolutionGuard } from "@/sync/draft-resolution-guard"
import { migrateLocalDraftScope } from "@/sync/draft-sync"
import { ContextRefKinds, type JSONContent } from "@threahq/types"
import type { DraftContextRef } from "@/lib/context-bag/types"
import { db, type CachedDraft } from "@/db"
import { resetDraftStoreCache, seedDraftCacheFromIdb } from "@/stores/draft-store"
import * as draftStore from "@/stores/draft-store"
import * as currentUserHook from "./use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"
import * as sealDraft from "@/lib/crypto/seal-draft"
import { seedDecryption, clearDecryptCache, getCachedDecryption } from "@/lib/crypto/decrypt-cache"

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

describe("getDraftMessageKey", () => {
  it("should return stream key format for stream type", () => {
    expect(getDraftMessageKey({ type: "stream", streamId: "stream_123" })).toBe("stream:stream_123")
  })

  it("should return thread key format for a message anchor", () => {
    expect(getDraftMessageKey({ type: "thread", anchorId: "msg_456" })).toBe("thread:msg_456")
  })

  it("should return thread key format for a card (event) anchor", () => {
    expect(getDraftMessageKey({ type: "thread", anchorId: "event_789" })).toBe("thread:event_789")
  })
})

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
    it("should return isLoaded=false while the draft cache is unseeded", () => {
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      expect(result.current.isLoaded).toBe(false)
      expect(result.current.contentJson).toEqual(EMPTY_DOC)
      expect(result.current.attachments).toEqual([])
    })

    it("should return isLoaded=true after the cache is seeded with no data", async () => {
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await seedDraftCacheFromIdb(workspaceId)
      })

      expect(result.current.isLoaded).toBe(true)
      expect(result.current.contentJson).toEqual(EMPTY_DOC)
      expect(result.current.attachments).toEqual([])
    })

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

    it("should return empty state for a scope with no loaded draft", async () => {
      const oldDraftKey = "stream:stream_old"
      const newDraftKey = "stream:stream_new"
      await upsertLoadedDraft(workspaceId, oldDraftKey, {
        contentJson: makeDoc("Old draft"),
        attachments: [{ id: "attach_old", filename: "old.txt", mimeType: "text/plain", sizeBytes: 100 }],
      })

      const { result, rerender } = renderHook(({ key }) => useDraftMessage(workspaceId, key), {
        initialProps: { key: oldDraftKey },
      })

      expect(result.current.attachments).toHaveLength(1)

      rerender({ key: newDraftKey })

      expect(result.current.contentJson).toEqual(EMPTY_DOC)
      expect(result.current.attachments).toEqual([])
    })
  })

  describe("saveDraft", () => {
    it("should persist content as a draft_ row scoped to the key + a loaded pointer", async () => {
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const newContent = makeDoc("New content")

      await act(async () => {
        await result.current.saveDraft(newContent)
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted).toMatchObject({ scope: draftKey, workspaceId, contentJson: newContent, attachments: [] })
      expect(persisted!.id.startsWith("draft_")).toBe(true)
    })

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

    it("can keep an existing empty row alive for a filing-only scope move", async () => {
      const row = await upsertLoadedDraft(workspaceId, draftKey, {
        contentJson: makeDoc("something"),
        attachments: [],
      })
      const identity = { current: row.id }
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, identity))

      await act(async () => {
        await result.current.saveDraft(EMPTY_DOC, [], undefined, { keepEmpty: true })
      })

      expect(await loadedDraft(draftKey)).toMatchObject({ id: row.id, contentJson: EMPTY_DOC })
      expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(row.id)
    })

    it("should preserve existing attachments when saving content", async () => {
      const existingAttachments = [{ id: "attach_1", filename: "file.txt", mimeType: "text/plain", sizeBytes: 50 }]
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("x"), attachments: existingAttachments })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const updatedContent = makeDoc("Updated content")

      await act(async () => {
        await result.current.saveDraft(updatedContent)
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted).toMatchObject({ contentJson: updatedContent, attachments: existingAttachments })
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

    it("should keep the draft alive when content goes empty but contextRefs is non-empty", async () => {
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
        contentJson: makeDoc("x"),
        attachments: [],
        contextRefs: existingRefs,
      })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await result.current.saveDraft(EMPTY_DOC)
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted).toMatchObject({ contentJson: EMPTY_DOC, contextRefs: existingRefs })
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

    it("does not resurrect a save that was deliberately cancelled before teardown", async () => {
      const { result, unmount } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      act(() => {
        result.current.saveDraftDebounced(makeDoc("Moot"))
        result.current.cancelPendingSave()
      })
      unmount()

      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(await loadedDraft(draftKey)).toBeUndefined()
    })
  })

  describe("addAttachment", () => {
    it("should add attachment to an empty (absent) draft", async () => {
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      const attachment = { id: "attach_1", filename: "new.txt", mimeType: "text/plain", sizeBytes: 100 }

      await act(async () => {
        await result.current.addAttachment(attachment)
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted).toMatchObject({ scope: draftKey, contentJson: EMPTY_DOC, attachments: [attachment] })
    })

    it("should not add a duplicate attachment", async () => {
      const existingAttachment = { id: "attach_1", filename: "existing.txt", mimeType: "text/plain", sizeBytes: 50 }
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: EMPTY_DOC, attachments: [existingAttachment] })

      const putSpy = vi.spyOn(db.drafts, "put")
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await result.current.addAttachment(existingAttachment)
      })

      expect(putSpy).not.toHaveBeenCalled()
    })

    it("adds several files picked at once to ONE detached row", async () => {
      // Uploads finishing together queue one call each, all before the first
      // one's create resolves. Honoring their null identity forked a detached
      // row per file (ten one-attachment drafts in a DM, all surviving the send).
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("typed"), attachments: [] })
      const pointerId = (await db.composerLoaded.get([workspaceId, draftKey]))?.draftId
      const contentDraftIdRef = { current: null as string | null }
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

      await act(async () => {
        await Promise.all([
          result.current.addAttachment({ id: "attach_a", filename: "a.png", mimeType: "image/png", sizeBytes: 1 }),
          result.current.addAttachment({ id: "attach_b", filename: "b.png", mimeType: "image/png", sizeBytes: 2 }),
        ])
      })

      const rows = await db.drafts.where("[workspaceId+scope]").equals([workspaceId, draftKey]).toArray()
      const detached = rows.filter((row) => row.id !== pointerId)
      expect(detached).toHaveLength(1)
      expect(detached[0].attachments.map((a) => a.id)).toEqual(["attach_a", "attach_b"])
      // The pointer draft is untouched: this composer never hydrated it.
      expect(rows.find((row) => row.id === pointerId)?.attachments).toEqual([])
    })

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
    it("should remove an attachment from the draft", async () => {
      const attachments = [
        { id: "attach_1", filename: "file1.txt", mimeType: "text/plain", sizeBytes: 50 },
        { id: "attach_2", filename: "file2.txt", mimeType: "text/plain", sizeBytes: 100 },
      ]
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("Some content"), attachments })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await result.current.removeAttachment("attach_1")
      })

      const persisted = await loadedDraft(draftKey)
      expect(persisted?.attachments).toEqual([
        { id: "attach_2", filename: "file2.txt", mimeType: "text/plain", sizeBytes: 100 },
      ])
    })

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

  describe("clearDraft", () => {
    it("should delete the loaded draft and its pointer", async () => {
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("x"), attachments: [] })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      await act(async () => {
        await result.current.clearDraft()
      })

      expect(await loadedDraft(draftKey)).toBeUndefined()
      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
    })

    it("should cancel a pending debounced save", async () => {
      const putSpy = vi.spyOn(db.drafts, "put")
      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))

      act(() => {
        result.current.saveDraftDebounced(makeDoc("Will be cancelled"))
      })

      await act(async () => {
        await result.current.clearDraft()
      })

      await new Promise((r) => setTimeout(r, 700))
      expect(putSpy).not.toHaveBeenCalled()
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

    it("uses an idempotent delete cleanup for a never-confirmed draft instead of a CAS resolve", async () => {
      await db.pendingOperations.clear()
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("x"), attachments: [] })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey))
      await act(async () => {
        await result.current.resolveDraft()
      })

      expect(await loadedDraft(draftKey)).toBeUndefined()
      expect(await db.pendingOperations.where("type").equals("resolve_draft").count()).toBe(0)
      const deletes = await db.pendingOperations.where("type").equals("delete_draft").toArray()
      expect(deletes).toHaveLength(1)
      expect(typeof deletes[0]?.payload.draftId).toBe("string")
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

    it("a stale debounced save that already read the loaded row does NOT restash it after send", async () => {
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

      const observedResolveSeq = getScopeResolveSeq(workspaceId, draftKey)
      const realGet = db.drafts.get.bind(db.drafts)
      let injectedResolve = false
      vi.spyOn(db.drafts, "get").mockImplementation((async (key: string) => {
        const row = await realGet(key)
        if (key === "draft_confirmed" && !injectedResolve) {
          injectedResolve = true
          await resolveLoadedDraft(workspaceId, draftKey)
        }
        return row
      }) as never)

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

    it("a create from a non-debounce path (no observed seq) is never blocked post-send", async () => {
      // share-target, attachments, DM-scope migration, etc. call upsertLoadedDraft
      // without an observed seq, so a just-resolved scope must not silently drop
      // their content (the data-loss regression the UX review caught).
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
      await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("shared content"), attachments: [] })

      expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeDefined()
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
      expect(persisted?.ciphertext).toBe("ct_sealed")
      expect(persisted?.e2eVersion).toBe(2)
      // The plaintext body never lands on disk — only the empty placeholder does.
      expect(persisted?.contentJson).toEqual(EMPTY_DOC)
      expect(sealSpy).toHaveBeenCalledWith(
        expect.objectContaining({ senderId: "user_1", streamId: e2eStreamId, contentJson: makeDoc("top secret") })
      )
      // And it is queued to roam to the author's other devices.
      expect(await db.pendingOperations.where("type").equals("upsert_draft").count()).toBe(1)
    })

    it("surfaces the decrypted body on load via the shared decrypt cache", async () => {
      await putSealedLoaded("draft_sealed")
      // The plaintext is in the shared cache — seeded by the authoring device's
      // save, or (on a fresh device) populated by the read path's decrypt. Either
      // way the composer reads it back the same way a message does.
      seedDecryption("draft_sealed", { contentMarkdown: "decrypted body", contentJson: makeDoc("decrypted body") })

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

      await waitFor(() => expect(result.current.isLoaded).toBe(true))
      expect(result.current.contentJson).toEqual(makeDoc("decrypted body"))
      expect(result.current.isDecrypting).toBe(false)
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

    it("re-seeds the decrypt cache on every edit of the same draft id (no stale first edit)", async () => {
      // A draft id is stable across edits, so the seal path must REPLACE the
      // cached plaintext each time. Without `invalidateDecryption`, `seedDecryption`
      // would short-circuit on the already-decrypted id and the read path would
      // serve the FIRST edit forever — the latest keystrokes look lost on remount
      // (safe in the sealed row at rest, but never displayed).
      vi.spyOn(sealDraft, "sealDraftContent").mockResolvedValue({
        ciphertext: "ct",
        envelope: { v: 2 },
        e2eVersion: 2,
        contentMarkdown: "x",
        attachmentRefs: [],
      })
      await seedDraftCacheFromIdb(workspaceId)

      await upsertLoadedDraft(
        workspaceId,
        draftKey,
        { contentJson: makeDoc("first edit"), attachments: [] },
        { senderId: "user_1", streamId: e2eStreamId }
      )
      const id = (await db.composerLoaded.get([workspaceId, draftKey]))!.draftId!
      expect(getCachedDecryption(id)?.value?.contentJson).toEqual(makeDoc("first edit"))

      await upsertLoadedDraft(
        workspaceId,
        draftKey,
        { contentJson: makeDoc("second edit"), attachments: [] },
        { senderId: "user_1", streamId: e2eStreamId }
      )
      expect(getCachedDecryption(id)?.value?.contentJson).toEqual(makeDoc("second edit"))
    })

    it("keeps content in the composer (no plaintext written) when the session is locked", async () => {
      vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(LOCKED_SESSION)
      const sealSpy = vi.spyOn(sealDraft, "sealDraftContent")

      const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

      await act(async () => {
        await result.current.saveDraft(makeDoc("secret while locked"))
      })

      expect(sealSpy).not.toHaveBeenCalled()
      expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(0)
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

      it("surfaces decrypted attachments recovered from the refs, not the empty at-rest row", async () => {
        await putSealedLoaded("draft_sealed")
        seedDecryption("draft_sealed", {
          contentMarkdown: "hi",
          contentJson: makeDoc("hi"),
          attachmentRefs: [ref("att_7", "p.pdf", 99)],
          sources: [],
        })

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))

        await waitFor(() => expect(result.current.isLoaded).toBe(true))
        expect(result.current.attachments).toEqual([
          { id: "att_7", filename: "p.pdf", mimeType: "text/plain", sizeBytes: 99 },
        ])
      })

      it("addAttachment re-seals with the new attachment, reading the body from the decrypt cache", async () => {
        await putSealedLoaded("draft_sealed")
        seedDecryption("draft_sealed", {
          contentMarkdown: "hi",
          contentJson: makeDoc("hi"),
          attachmentRefs: [],
          sources: [],
        })
        const sealSpy = sealMock([ref("att_9", "a.png", 5)])

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
        await waitFor(() => expect(result.current.isLoaded).toBe(true))

        await act(async () => {
          await result.current.addAttachment({ id: "att_9", filename: "a.png", mimeType: "image/png", sizeBytes: 5 })
        })

        expect(sealSpy).toHaveBeenCalledWith(
          expect.objectContaining({ contentJson: makeDoc("hi"), attachmentIds: ["att_9"] })
        )
      })

      it("does not mint a detached row for a file a sealed sibling already holds", async () => {
        // The sealed branch of the scope-wide guard: a sibling's attachments live
        // only in the decrypt cache (E2EE-4), so the guard has to read them there.
        await putSealedLoaded("draft_ptr")
        await db.drafts.put({
          id: "draft_sib",
          workspaceId,
          scope: draftKey,
          contentJson: EMPTY_DOC,
          attachments: [],
          ciphertext: "ct_sib",
          envelope: { v: 2 },
          e2eVersion: 2,
          clientUpdatedAt: Date.now(),
        })
        await seedDraftCacheFromIdb(workspaceId)
        seedDecryption("draft_sib", {
          contentMarkdown: "",
          contentJson: EMPTY_DOC,
          attachmentRefs: [ref("att_z", "z.png", 7)],
          sources: [],
        })
        const sealSpy = sealMock([ref("att_z", "z.png", 7)])
        const contentDraftIdRef = { current: null as string | null }

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId, contentDraftIdRef))

        await act(async () => {
          await result.current.addAttachment({ id: "att_z", filename: "z.png", mimeType: "image/png", sizeBytes: 7 })
        })

        expect(sealSpy).not.toHaveBeenCalled()
        expect(await db.drafts.where("scope").equals(draftKey).count()).toBe(2)
      })

      it("a content-only save preserves the draft's already-sealed attachments", async () => {
        await putSealedLoaded("draft_sealed")
        seedDecryption("draft_sealed", {
          contentMarkdown: "old",
          contentJson: makeDoc("old"),
          attachmentRefs: [ref("att_3", "x.txt", 3)],
          sources: [],
        })
        const sealSpy = sealMock([ref("att_3", "x.txt", 3)])

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
        await waitFor(() => expect(result.current.isLoaded).toBe(true))

        // A keystroke save carries no attachments arg — the sealed set must survive.
        await act(async () => {
          await result.current.saveDraft(makeDoc("new"))
        })

        expect(sealSpy).toHaveBeenCalledWith(expect.objectContaining({ attachmentIds: ["att_3"] }))
      })

      it("removeAttachment re-seals without the removed id", async () => {
        await putSealedLoaded("draft_sealed")
        seedDecryption("draft_sealed", {
          contentMarkdown: "body",
          contentJson: makeDoc("body"),
          attachmentRefs: [ref("att_a", "a", 1), ref("att_b", "b", 1)],
          sources: [],
        })
        const sealSpy = sealMock([ref("att_b", "b", 1)])

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
        await waitFor(() => expect(result.current.isLoaded).toBe(true))

        await act(async () => {
          await result.current.removeAttachment("att_a")
        })

        expect(sealSpy).toHaveBeenCalledWith(expect.objectContaining({ attachmentIds: ["att_b"] }))
      })

      it("removeAttachment clears the draft when it leaves no body and no attachments", async () => {
        await putSealedLoaded("draft_sealed")
        seedDecryption("draft_sealed", {
          contentMarkdown: "",
          contentJson: EMPTY_DOC,
          attachmentRefs: [ref("att_only", "only", 1)],
          sources: [],
        })
        const sealSpy = sealMock()

        const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, e2eStreamId))
        await waitFor(() => expect(result.current.isLoaded).toBe(true))

        await act(async () => {
          await result.current.removeAttachment("att_only")
        })

        expect(sealSpy).not.toHaveBeenCalled()
        expect(await loadedDraft(draftKey)).toBeUndefined()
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

  it("clears the staging buffer on discard (clearLoadedDraft)", async () => {
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("hello"), attachments: [] })
    stageDraftContent(workspaceId, draftKey, makeDoc("hello world"))

    await clearLoadedDraft(workspaceId, draftKey)

    expect(readStagedDraft(workspaceId, draftKey)).toBeNull()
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

  it("clears the staging buffer on stash", async () => {
    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("to stash"), attachments: [] })
    stageDraftContent(workspaceId, draftKey, makeDoc("to stash"))

    await stashLoadedDraft(workspaceId, draftKey)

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

  it("carries the expected row's baseVersion forward (no split on the next push)", async () => {
    await seedXY()
    await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_Y")

    await upsertLoadedDraft(workspaceId, draftKey, { contentJson: makeDoc("more"), attachments: [] }, undefined, {
      expectedDraftId: "draft_X",
    })

    expect((await db.drafts.get("draft_X"))?.baseVersion).toBe(3)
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

  it("claims the pointer on the MINTED-id create when the scope has none; a deleted named id still drops", async () => {
    await seedXY()
    await db.drafts.delete("draft_X")
    await db.composerLoaded.delete([workspaceId, draftKey])

    // Named-but-deleted: dropped even with a free pointer (no resurrection).
    const dropped = await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("recreated"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_X" }
    )
    expect(dropped).toBeNull()
    expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()

    // The detached-create path (a just-minted id) may create — and claims the
    // free pointer.
    const created = await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("recreated"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_fresh_minted", createIfMissing: true }
    )
    expect(created).not.toBeNull()
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe(created!.id)
  })

  it("clearLoadedDraft deletes the expected row by id and leaves a moved-on pointer alone", async () => {
    await seedXY()
    await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_Y")

    await clearLoadedDraft(workspaceId, draftKey, "draft_X")

    expect(await db.drafts.get("draft_X")).toBeUndefined()
    expect((await db.drafts.get("draft_Y"))?.contentJson).toEqual(makeDoc("Y body"))
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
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

  it("an empty debounced save landing after a repoint deletes its own row, not the new pointer's", async () => {
    await seedXY()
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    act(() => {
      result.current.saveDraftDebounced(EMPTY_DOC)
    })
    await act(async () => {
      await restoreStashedDraftToComposer(workspaceId, draftKey, "draft_Y")
      contentDraftIdRef.current = "draft_Y"
    })
    await vi.waitFor(async () => {
      expect(await db.drafts.get("draft_X")).toBeUndefined()
    })
    expect((await db.drafts.get("draft_Y"))?.contentJson).toEqual(makeDoc("Y body"))
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_Y")
    expect(contentDraftIdRef.current).toBe("draft_Y")
  })

  it("does not drag the identity ref back when a flush for a superseded row resolves", async () => {
    // The composer's repoint branch flushes X's content while the ref still reads
    // X, then advances the ref to Y. The resolving flush must not pull it back —
    // the next keystroke would write Y's body into X's row.
    await seedXY()
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    await act(async () => {
      const flushed = result.current.saveDraft(makeDoc("X body and typing"), undefined, "draft_X")
      contentDraftIdRef.current = "draft_Y"
      await flushed
    })

    expect(contentDraftIdRef.current).toBe("draft_Y")
    expect((await db.drafts.get("draft_X"))?.contentJson).toEqual(makeDoc("X body and typing"))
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

  it("does not drag the identity ref back when an addAttachment for a superseded row resolves", async () => {
    // Same shape as the flush case above, through the attachment path: the ref
    // moves X → Y while the upsert is in flight; the resolving call must not
    // pull it back onto X.
    await seedXY()
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    await act(async () => {
      const added = result.current.addAttachment({
        id: "attach_1",
        filename: "a.txt",
        mimeType: "text/plain",
        sizeBytes: 10,
      })
      contentDraftIdRef.current = "draft_Y"
      await added
    })

    expect(contentDraftIdRef.current).toBe("draft_Y")
    expect((await db.drafts.get("draft_X"))?.attachments.map((a) => a.id)).toEqual(["attach_1"])
  })

  it("does not drag the identity ref back when a removeAttachment for a superseded row empties it", async () => {
    await db.drafts.put({
      id: "draft_X",
      workspaceId,
      scope: draftKey,
      contentJson: EMPTY_DOC,
      attachments: [{ id: "attach_1", filename: "a.txt", mimeType: "text/plain", sizeBytes: 10 }],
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
    await db.composerLoaded.put({ scope: draftKey, workspaceId, draftId: "draft_Y" })
    await seedDraftCacheFromIdb(workspaceId)
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    await act(async () => {
      const removed = result.current.removeAttachment("attach_1")
      contentDraftIdRef.current = "draft_Y"
      await removed
    })

    // X emptied out and went away; the ref still speaks for Y, not null.
    expect(await db.drafts.get("draft_X")).toBeUndefined()
    expect(contentDraftIdRef.current).toBe("draft_Y")
  })

  it("cancelPendingSave drops an armed debounce without persisting it", async () => {
    await seedXY()
    const contentDraftIdRef = { current: null as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    act(() => {
      result.current.saveDraftDebounced(EMPTY_DOC)
    })
    act(() => {
      result.current.cancelPendingSave()
    })
    await act(async () => {
      // A NEGATIVE outcome (the cancelled timer must not fire) has nothing to
      // poll for; the bounded wait can only weaken with runner slowness, never
      // false-fail — the assertion below holds whether or not more time passes.
      await new Promise((r) => setTimeout(r, 700))
    })

    // The armed empty save was pointer-addressed (null identity): had it fired it
    // would have cleared the scope's loaded row.
    expect((await db.drafts.get("draft_X"))?.contentJson).toEqual(makeDoc("X body"))
    expect((await db.composerLoaded.get([workspaceId, draftKey]))?.draftId).toBe("draft_X")
  })

  it("saveDraft reports null when the E2E gate refused to persist", async () => {
    // Locked session on an encrypted scope: nothing reaches disk, so the caller
    // must not blank the editor.
    await seedDraftCacheFromIdb(workspaceId)
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, "stream_e2e_root"))

    let saved: unknown = "unset"
    await act(async () => {
      saved = await result.current.saveDraft(makeDoc("typed while locked"))
    })

    expect(saved).toBeNull()
    expect(await db.drafts.toArray()).toEqual([])
  })

  it("saveDraft reports the persisted row on a plaintext save", async () => {
    await seedXY()
    const contentDraftIdRef = { current: "draft_X" as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    const saved: unknown[] = []
    await act(async () => {
      saved.push(await result.current.saveDraft(makeDoc("more X")))
    })

    expect(saved[0]).toMatchObject({ id: "draft_X", contentJson: makeDoc("more X") })
  })

  it("records the created id on the create path (empty scope, no identity yet)", async () => {
    await seedDraftCacheFromIdb(workspaceId)
    const contentDraftIdRef = { current: null as string | null }
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    await act(async () => {
      await result.current.saveDraft(makeDoc("first words"))
    })

    const pointerId = (await db.composerLoaded.get([workspaceId, draftKey]))?.draftId
    expect(pointerId).toBeDefined()
    expect(contentDraftIdRef.current).toBe(pointerId)
    expect((await db.drafts.get(pointerId!))?.contentJson).toEqual(makeDoc("first words"))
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

  it("drops an identical late save after the row moves instead of creating a duplicate", async () => {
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
    const row = await db.drafts.get("draft_T")
    await migrateLocalDraftScope(workspaceId, draftKey, { ...row!, scope: otherScope })

    const saved = await upsertLoadedDraft(
      workspaceId,
      draftKey,
      { contentJson: makeDoc("same body"), attachments: [] },
      undefined,
      { expectedDraftId: "draft_T" }
    )

    expect(saved?.id).toBe("draft_T")
    expect(await db.drafts.get("draft_T")).toMatchObject({ scope: otherScope, contentJson: makeDoc("same body") })
    expect((await db.drafts.toArray()).map((draft) => draft.id)).toEqual(["draft_T"])
    expect(await db.composerLoaded.get([workspaceId, draftKey])).toBeUndefined()
    expect((await db.composerLoaded.get([workspaceId, otherScope]))?.draftId).toBe("draft_T")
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

  it("records the composer's identity before the store announces the pointer it just claimed", async () => {
    // The store emit re-renders the composer synchronously. An identity still
    // null at that point makes its own first create look like a foreign draft
    // arriving — an editor the send just cleared then rehydrates the saved prefix.
    await seedDraftCacheFromIdb(workspaceId)
    const contentDraftIdRef = { current: null as string | null }
    const announce = draftStore.upsertLoadedDraftInCache
    const identityAtAnnounce: Array<{ announced: string; identity: string | null }> = []
    vi.spyOn(draftStore, "upsertLoadedDraftInCache").mockImplementation((ws, row, scope) => {
      identityAtAnnounce.push({ announced: row.id, identity: contentDraftIdRef.current })
      announce(ws, row, scope)
    })
    const { result } = renderHook(() => useDraftMessage(workspaceId, draftKey, undefined, contentDraftIdRef))

    await act(async () => {
      await result.current.saveDraft(makeDoc("Fi"))
    })

    const id = (await db.composerLoaded.get([workspaceId, draftKey]))?.draftId
    expect(identityAtAnnounce).toEqual([{ announced: id, identity: id }])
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

  it("should write into its own loaded draft when both workspaces have one", async () => {
    await seedPair(sharedScope)

    await upsertLoadedDraft(wsA, sharedScope, { contentJson: makeDoc("edited in a"), attachments: [] })

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: {
        pointers: [{ scope: sharedScope, workspaceId: wsA, draftId: "draft_a" }],
        drafts: [expect.objectContaining({ id: "draft_a", contentJson: makeDoc("edited in a") })],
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

  it.each([
    ["clearLoadedDraft", (workspace: string, scope: string) => clearLoadedDraft(workspace, scope)],
    ["purgeScopeDrafts", (workspace: string, scope: string) => purgeScopeDrafts(workspace, scope)],
    ["purgePlaintextScopeDrafts", (workspace: string, scope: string) => purgePlaintextScopeDrafts(workspace, scope)],
  ])("should discard only its own draft and pointer through %s", async (_name, discard) => {
    await seedPair(sharedScope)

    await discard(wsA, sharedScope)

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: { pointers: [], drafts: [], targets: [] },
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

  it("should leave the other workspace's pointer at the same scope when an identity-addressed discard targets a moved-on pointer", async () => {
    await seed({
      drafts: [draftA, draftRow("draft_a2", wsA, sharedScope), draftB],
      pointers: [
        [wsA, sharedScope, "draft_a2"],
        [wsB, sharedScope, "draft_b"],
      ],
    })

    await clearLoadedDraft(wsA, sharedScope, "draft_a")

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: {
        pointers: [{ scope: sharedScope, workspaceId: wsA, draftId: "draft_a2" }],
        drafts: [draftRow("draft_a2", wsA, sharedScope)],
        targets: [],
      },
      b: untouchedB,
    })
  })

  it("should discard its own draft and pointer when an identity-addressed discard names the draft its pointer holds", async () => {
    await seedPair(sharedScope)

    await clearLoadedDraft(wsA, sharedScope, "draft_a")

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: { pointers: [], drafts: [], targets: [] },
      b: untouchedB,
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

  it("should move only its own pointer and clear only its own target when a draft returns to its host", async () => {
    await seedPair(hostScope)
    await db.composerTarget.bulkPut([
      { host: sharedScope, workspaceId: wsA, scope: hostScope },
      { host: sharedScope, workspaceId: wsB, scope: hostScope },
    ])

    await relocateLoadedDraft(wsA, hostScope, sharedScope, { targetHost: sharedScope })

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: {
        pointers: [{ scope: sharedScope, workspaceId: wsA, draftId: "draft_a" }],
        drafts: [draftRow("draft_a", wsA, sharedScope)],
        targets: [],
      },
      b: {
        pointers: [{ scope: hostScope, workspaceId: wsB, draftId: "draft_b" }],
        drafts: [draftRow("draft_b", wsB, hostScope)],
        targets: [{ host: sharedScope, workspaceId: wsB, scope: hostScope }],
      },
    })
  })

  it("should point only its own target at the new scope when a draft moves off its host", async () => {
    await seedPair(sharedScope)
    await db.composerTarget.put({ host: sharedScope, workspaceId: wsB, scope: sharedScope })

    await relocateLoadedDraft(wsA, sharedScope, hostScope, { targetHost: sharedScope })

    expect({ a: await stateOf(wsA), b: await stateOf(wsB) }).toEqual({
      a: {
        pointers: [{ scope: hostScope, workspaceId: wsA, draftId: "draft_a" }],
        drafts: [draftRow("draft_a", wsA, hostScope)],
        targets: [{ host: sharedScope, workspaceId: wsA, scope: hostScope }],
      },
      b: {
        ...untouchedB,
        targets: [{ host: sharedScope, workspaceId: wsB, scope: sharedScope }],
      },
    })
  })
})
