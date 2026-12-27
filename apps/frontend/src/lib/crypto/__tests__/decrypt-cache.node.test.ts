import { decryptOpts } from "@/test/decrypt-opts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearDecryptCache, getCachedDecryption, requestDecryption } from "../decrypt-cache"
import * as messageEnvelope from "../message-envelope"

const STUB_OPTS = decryptOpts({
  privateKey: {} as CryptoKey,
  recipientKeyId: "e2ek_alice",
  workspaceId: "ws_1",
  streamId: "stream_1",
})

function stubDecrypt(returnValue: messageEnvelope.DecryptedMessageContent | null) {
  return vi.spyOn(messageEnvelope, "tryDecryptMessagePayload").mockResolvedValue(returnValue)
}

beforeEach(() => {
  clearDecryptCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("decrypt-cache", () => {
  it("returns the decrypted content from cache after the first request", async () => {
    const decrypt = stubDecrypt({ contentMarkdown: "hello", contentJson: { type: "doc", content: [] } })
    await requestDecryption("evt_1", { contentMarkdown: "ph", envelope: { fake: true }, sealedFor: null }, STUB_OPTS)
    const cached = getCachedDecryption("evt_1")
    expect(cached?.status).toBe("decrypted")
    expect(cached?.value?.contentMarkdown).toBe("hello")
    expect(decrypt).toHaveBeenCalledTimes(1)
  })

  it("coalesces concurrent requests for the same event into a single decrypt", async () => {
    const decrypt = stubDecrypt({ contentMarkdown: "hi", contentJson: { type: "doc", content: [] } })
    await Promise.all([
      requestDecryption("evt_dup", { contentMarkdown: "ph", envelope: {}, sealedFor: null }, STUB_OPTS),
      requestDecryption("evt_dup", { contentMarkdown: "ph", envelope: {}, sealedFor: null }, STUB_OPTS),
      requestDecryption("evt_dup", { contentMarkdown: "ph", envelope: {}, sealedFor: null }, STUB_OPTS),
    ])
    expect(decrypt).toHaveBeenCalledTimes(1)
  })

  it("drops in-flight decrypt results that resolve after clearDecryptCache (no plaintext leak past lock)", async () => {
    let resolveDecrypt: (value: messageEnvelope.DecryptedMessageContent | null) => void = () => {}
    vi.spyOn(messageEnvelope, "tryDecryptMessagePayload").mockImplementation(
      () =>
        new Promise<messageEnvelope.DecryptedMessageContent | null>((r) => {
          resolveDecrypt = r
        })
    )
    const pending = requestDecryption("evt_race", { contentMarkdown: "ph", envelope: {}, sealedFor: null }, STUB_OPTS)
    expect(getCachedDecryption("evt_race")?.status).toBe("pending")

    clearDecryptCache()
    expect(getCachedDecryption("evt_race")).toBeUndefined()

    resolveDecrypt({ contentMarkdown: "secret", contentJson: { type: "doc", content: [] } })
    await pending
    expect(getCachedDecryption("evt_race")).toBeUndefined()
  })

  it("evicts the least recently used entry when the cache exceeds its cap", async () => {
    let counter = 0
    vi.spyOn(messageEnvelope, "tryDecryptMessagePayload").mockImplementation(async () => ({
      contentMarkdown: `m${counter++}`,
      contentJson: { type: "doc", content: [] },
    }))
    for (let i = 0; i < 5_001; i++) {
      await requestDecryption(`evt_${i}`, { contentMarkdown: "ph", envelope: {}, sealedFor: null }, STUB_OPTS)
    }
    expect(getCachedDecryption("evt_0")).toBeUndefined()
    expect(getCachedDecryption("evt_5000")?.status).toBe("decrypted")
  })
})
