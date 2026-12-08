import { afterEach, describe, expect, it, vi } from "vitest"
import { sealStreamRename, StreamNameSealUnavailableError } from "../stream-rename"
import * as e2eSession from "@/stores/e2e-session-store"
import * as streamKeyCache from "../stream-key-cache"
import * as messageEnvelope from "../message-envelope"
import { clearStreamNameCache } from "../stream-name-cache"

const WS = "ws_1"
const STREAM = "stream_01"
const USER = "usr_alice"

type SessionState = ReturnType<typeof e2eSession.getE2eSessionState>

function lockedSession(): SessionState {
  return {
    status: "locked",
    keyId: null,
    publicKey: null,
    privateKey: null,
    deviceTrusted: false,
    error: null,
  } as SessionState
}

function unlockedSession(): SessionState {
  return {
    status: "unlocked",
    keyId: "e2ek_alice",
    publicKey: null,
    privateKey: {} as CryptoKey,
    deviceTrusted: false,
    error: null,
  } as SessionState
}

afterEach(() => {
  vi.restoreAllMocks()
  clearStreamNameCache()
})

describe("sealStreamRename", () => {
  it("throws instead of falling back to plaintext when the session is locked", async () => {
    vi.spyOn(e2eSession, "getE2eSessionState").mockReturnValue(lockedSession())
    const sealSpy = vi.spyOn(messageEnvelope, "sealStreamName")

    await expect(
      sealStreamRename({ workspaceId: WS, streamId: STREAM, userId: USER, name: "Therapy notes" })
    ).rejects.toBeInstanceOf(StreamNameSealUnavailableError)
    // The whole point: a locked rename must never reach the seal/plaintext write.
    expect(sealSpy).not.toHaveBeenCalled()
  })

  it("returns only the sealed fields (no plaintext) when unlocked", async () => {
    vi.spyOn(e2eSession, "getE2eSessionState").mockReturnValue(unlockedSession())
    vi.spyOn(streamKeyCache, "resolveCurrentStreamKey").mockResolvedValue({
      key: new Uint8Array(32),
      keyGeneration: 0,
    } as never)
    vi.spyOn(messageEnvelope, "sealStreamName").mockResolvedValue({
      ciphertext: "Y3Q=",
      envelope: { v: 1 } as never,
    })

    const fields = await sealStreamRename({ workspaceId: WS, streamId: STREAM, userId: USER, name: "Therapy notes" })

    expect(fields).toEqual({ sealedNameCiphertext: "Y3Q=", sealedNameEnvelope: { v: 1 } })
    expect(fields).not.toHaveProperty("displayName")
  })
})
