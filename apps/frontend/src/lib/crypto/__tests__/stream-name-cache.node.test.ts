import { decryptOpts } from "@/test/decrypt-opts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  applyDecryptedNameOverlay,
  clearStreamNameCache,
  getCachedStreamName,
  requestStreamName,
  streamNameCacheKey,
} from "../stream-name-cache"
import * as messageEnvelope from "../message-envelope"

const STUB_OPTS = decryptOpts({
  privateKey: {} as CryptoKey,
  recipientKeyId: "e2ek_alice",
  workspaceId: "ws_1",
  streamId: "stream_1",
})

const PAYLOAD = { ciphertext: "ct_1", envelope: { v: 2 } }
const KEY = streamNameCacheKey("ws_1", "stream_1", "ct_1")

function stubOpen(returnValue: string | null) {
  return vi.spyOn(messageEnvelope, "tryOpenStreamName").mockResolvedValue(returnValue)
}

beforeEach(() => {
  clearStreamNameCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("stream-name-cache", () => {
  it("returns the decrypted name from cache after the first request", async () => {
    const open = stubOpen("Quarterly Planning")
    await requestStreamName(KEY, PAYLOAD, STUB_OPTS)
    expect(getCachedStreamName(KEY)).toBe("Quarterly Planning")
    expect(open).toHaveBeenCalledTimes(1)
  })

  it("coalesces concurrent requests for the same key into a single decrypt", async () => {
    const open = stubOpen("Once")
    await Promise.all([
      requestStreamName(KEY, PAYLOAD, STUB_OPTS),
      requestStreamName(KEY, PAYLOAD, STUB_OPTS),
      requestStreamName(KEY, PAYLOAD, STUB_OPTS),
    ])
    expect(open).toHaveBeenCalledTimes(1)
  })

  it("does not cache a failed/locked decrypt, so a later request retries", async () => {
    const open = stubOpen(null)
    await requestStreamName(KEY, PAYLOAD, STUB_OPTS)
    expect(getCachedStreamName(KEY)).toBeNull()
    await requestStreamName(KEY, PAYLOAD, STUB_OPTS)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it("drops in-flight decrypt results that resolve after clearStreamNameCache (no plaintext leak past lock)", async () => {
    let resolveOpen: (value: string | null) => void = () => {}
    vi.spyOn(messageEnvelope, "tryOpenStreamName").mockImplementation(
      () =>
        new Promise<string | null>((r) => {
          resolveOpen = r
        })
    )
    const pending = requestStreamName(KEY, PAYLOAD, STUB_OPTS)

    // Session locks (or account switches) while the decrypt is still in flight.
    clearStreamNameCache()

    // The decrypt now resolves — its plaintext must NOT be written back.
    resolveOpen("Top Secret")
    await pending
    expect(getCachedStreamName(KEY)).toBeNull()
  })
})

describe("applyDecryptedNameOverlay", () => {
  type Row = {
    id: string
    displayName: string | null
    e2eEnabled?: boolean
    sealedNameCiphertext?: string | null
  }

  const sealedRow: Row = {
    id: "stream_1",
    displayName: "New scratchpad",
    e2eEnabled: true,
    sealedNameCiphertext: "ct_1",
  }

  it("overlays the decrypted name onto displayName for a sealed E2E stream", async () => {
    stubOpen("Budget 2026")
    await requestStreamName(KEY, PAYLOAD, STUB_OPTS)

    const [overlaid] = applyDecryptedNameOverlay("ws_1", [sealedRow])
    expect(overlaid.displayName).toBe("Budget 2026")
    // The input row is not mutated — only a fresh copy carries the plaintext.
    expect(sealedRow.displayName).toBe("New scratchpad")
  })
})
