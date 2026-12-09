import { decryptOpts } from "@/test/decrypt-opts"
import { describe, it, expect, vi, beforeEach } from "vitest"
import { parseMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import { sealDraftContent } from "./seal-draft"
import { tryDecryptMessagePayload } from "./message-envelope"
import { clearAttachmentRefCache } from "./attachment-crypto"
import * as sessionStore from "@/stores/e2e-session-store"
import * as streamKeyCache from "./stream-key-cache"

const workspaceId = "ws_1"
const senderId = "user_1"
const streamId = "stream_e2e"
const draftId = "draft_1"

const makeDoc = (text: string): JSONContent => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
})

// A real 32-byte SSK so the seal/open below run actual AES-256-GCM (only the
// key resolution + session lookup are stubbed — the crypto itself is genuine).
const ssk = crypto.getRandomValues(new Uint8Array(32))

const unlockedSession = {
  status: "unlocked",
  keyId: "ek_1",
  publicKey: null,
  privateKey: {} as CryptoKey,
  deviceTrusted: true,
  error: null,
} as ReturnType<typeof sessionStore.getE2eSessionState>

beforeEach(() => {
  vi.restoreAllMocks()
  clearAttachmentRefCache()
})

describe("seal-draft", () => {
  it("round-trips a draft body through the stream SSK (seal → shared decrypt path)", async () => {
    vi.spyOn(sessionStore, "getE2eSessionState").mockReturnValue(unlockedSession)
    vi.spyOn(streamKeyCache, "resolveCurrentStreamKey").mockResolvedValue({ keyGeneration: 1, key: ssk })
    vi.spyOn(streamKeyCache, "resolveStreamKey").mockResolvedValue(ssk)

    const sealed = await sealDraftContent({
      workspaceId,
      senderId,
      streamId,
      draftId,
      contentJson: makeDoc("hello e2e world"),
    })
    expect(typeof sealed.ciphertext).toBe("string")
    expect(sealed.ciphertext.length).toBeGreaterThan(0)
    expect(sealed.e2eVersion).toBe(2)
    expect(sealed.contentMarkdown).toBe("hello e2e world")

    // Decrypt via the same primitive the shared decrypt-cache uses on read.
    const opened = await tryDecryptMessagePayload(
      { contentMarkdown: "", ciphertext: sealed.ciphertext, envelope: sealed.envelope, e2eVersion: sealed.e2eVersion },
      decryptOpts({
        privateKey: unlockedSession.privateKey!,
        recipientKeyId: unlockedSession.keyId!,
        workspaceId,
        streamId,
        rootStreamId: streamId,
      })
    )
    expect(opened?.contentJson).toEqual(parseMarkdown("hello e2e world"))
  })

  it("throws when the session is locked (the caller keeps content in the composer)", async () => {
    vi.spyOn(sessionStore, "getE2eSessionState").mockReturnValue({
      ...unlockedSession,
      status: "locked",
      privateKey: null,
      keyId: null,
    } as ReturnType<typeof sessionStore.getE2eSessionState>)

    await expect(
      sealDraftContent({ workspaceId, senderId, streamId, draftId, contentJson: makeDoc("secret") })
    ).rejects.toThrow()
  })
})
