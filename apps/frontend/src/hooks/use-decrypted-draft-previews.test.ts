import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import type { JSONContent } from "@threahq/types"
import type { CachedDraft } from "@/db"
import { useDecryptedDraftPreviews } from "./use-decrypted-draft-previews"
import { seedDecryption, clearDecryptCache, replaceDecryption } from "@/lib/crypto/decrypt-cache"
import * as messageEnvelope from "@/lib/crypto/message-envelope"
import * as currentUserHook from "./use-current-workspace-user-id"
import * as e2eSessionStore from "@/stores/e2e-session-store"

const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})
const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] }

const workspaceId = "ws_1"
const rootStreamId = "stream_e2e"

const unlocked = {
  status: "unlocked",
  keyId: "ek_1",
  publicKey: null,
  privateKey: {} as CryptoKey,
  deviceTrusted: true,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

const locked = {
  status: "locked",
  keyId: null,
  publicKey: null,
  privateKey: null,
  deviceTrusted: false,
  error: null,
} as ReturnType<typeof e2eSessionStore.useE2eSession>

function plaintextDraft(id: string, text: string): CachedDraft {
  return {
    id,
    workspaceId,
    scope: `stream:${rootStreamId}`,
    contentJson: makeDoc(text),
    attachments: [],
    clientUpdatedAt: 1,
  }
}

function sealedDraft(id: string, ciphertext = "ct_sealed"): CachedDraft {
  return {
    id,
    workspaceId,
    scope: `stream:${rootStreamId}`,
    contentJson: EMPTY_DOC,
    attachments: [],
    ciphertext,
    envelope: { v: 2 },
    e2eVersion: 2,
    clientUpdatedAt: 1,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  clearDecryptCache()
  vi.spyOn(currentUserHook, "useCurrentWorkspaceUserId").mockReturnValue("user_1")
  vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(unlocked)
})

describe("useDecryptedDraftPreviews", () => {
  it("reports a sealed draft as locked while the session is locked (no decrypt attempted)", () => {
    vi.spyOn(e2eSessionStore, "useE2eSession").mockReturnValue(locked)
    const draft = sealedDraft("draft_e")
    const { result } = renderHook(() => useDecryptedDraftPreviews(workspaceId, [{ draft, rootStreamId }]))
    expect(result.current.get("draft_e")).toEqual({ text: "", markdown: "", attachmentCount: 0, status: "locked" })
  })

  it("resolves each id independently across a mixed batch in one render", async () => {
    vi.spyOn(messageEnvelope, "tryDecryptMessagePayload").mockImplementation((payload) =>
      payload.ciphertext === "ct_fail" ? Promise.resolve(null) : new Promise<null>(() => {})
    )
    seedDecryption("draft_seeded", { contentMarkdown: "seeded body", contentJson: makeDoc("seeded body") })

    const inputs = [
      { draft: plaintextDraft("draft_plain", "plain body"), rootStreamId: undefined },
      { draft: sealedDraft("draft_seeded"), rootStreamId },
      { draft: sealedDraft("draft_fail", "ct_fail"), rootStreamId },
      { draft: sealedDraft("draft_hang", "ct_hang"), rootStreamId },
    ]
    const { result } = renderHook(() => useDecryptedDraftPreviews(workspaceId, inputs))

    await waitFor(() =>
      expect(result.current.get("draft_fail")).toEqual({ text: "", markdown: "", attachmentCount: 0, status: "failed" })
    )
    expect(result.current.get("draft_plain")).toEqual({
      text: "plain body",
      markdown: "plain body",
      attachmentCount: 0,
      status: "ready",
    })
    expect(result.current.get("draft_seeded")).toEqual({
      text: "seeded body",
      markdown: "seeded body",
      attachmentCount: 0,
      status: "ready",
    })
    expect(result.current.get("draft_hang")).toEqual({
      text: "",
      markdown: "",
      attachmentCount: 0,
      status: "decrypting",
    })
    expect(result.current.size).toBe(4)
  })

  it("should re-render only when one of its own drafts decrypts, not when an unrelated message does", async () => {
    const draft = sealedDraft("draft_watched")
    seedDecryption("draft_watched", { contentMarkdown: "watched", contentJson: makeDoc("watched") })
    const inputs = [{ draft, rootStreamId }]
    let renders = 0
    renderHook(() => {
      renders++
      return useDecryptedDraftPreviews(workspaceId, inputs)
    })
    const settled = renders

    seedDecryption("msg_unrelated", { contentMarkdown: "other", contentJson: makeDoc("other") })
    await Promise.resolve()
    await Promise.resolve()
    expect(renders).toBe(settled)

    replaceDecryption("draft_watched", { contentMarkdown: "edited", contentJson: makeDoc("edited") })
    await waitFor(() => expect(renders).toBe(settled + 1))
  })
})
