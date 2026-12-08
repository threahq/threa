import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  base64ToBytes,
  buildWrapAad,
  bytesToBase64,
  generateStreamKey,
  unwrapStreamKey,
  wrapStreamKey,
} from "@threahq/crypto"
import { generateUIK, type UserIdentityKey } from "../keys"
import {
  clearStreamKeyCache,
  computeMissingActorWraps,
  putStreamKey,
  rekeyStream,
  resolveCurrentStreamKey,
  resolveStreamKey,
  reviveStaleActorWraps,
} from "../stream-key-cache"
import { e2eKeyWrapsApi } from "@/api/e2e-key-wraps"

const WS = "ws_1"
const STREAM = "stream_01"
const KEY_ID = "e2ek_alice"

async function stubWrap(uik: UserIdentityKey, ssk: Uint8Array, currentKeyGeneration = 0) {
  const wrap = await wrapStreamKey({
    key: ssk,
    recipientPublicKey: uik.publicKey,
    aad: buildWrapAad({ streamId: STREAM, keyGeneration: 0, recipientKeyId: KEY_ID }),
  })
  return vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
    currentKeyGeneration,
    wraps: [
      {
        keyGeneration: 0,
        recipientKeyId: KEY_ID,
        recipientKind: "user",
        wrapEnc: bytesToBase64(wrap.enc),
        wrapCt: bytesToBase64(wrap.ct),
      },
    ],
    ownerUserId: "user_owner",
    liveActorRecipients: [],
  })
}

beforeEach(() => {
  clearStreamKeyCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("resolveStreamKey", () => {
  it("fetches, unwraps the recipient's wrap, and caches (one fetch for repeats)", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    const spy = await stubWrap(uik, ssk)

    const first = await resolveStreamKey({
      workspaceId: WS,
      streamId: STREAM,
      keyGeneration: 0,
      recipientKeyId: KEY_ID,
      privateKey: uik.privateKey,
    })
    const second = await resolveStreamKey({
      workspaceId: WS,
      streamId: STREAM,
      keyGeneration: 0,
      recipientKeyId: KEY_ID,
      privateKey: uik.privateKey,
    })

    expect(first).toEqual(ssk)
    expect(second).toEqual(ssk)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it("de-duplicates concurrent resolves of the same slot into one fetch", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    const spy = await stubWrap(uik, ssk)

    const [a, b] = await Promise.all([
      resolveStreamKey({
        workspaceId: WS,
        streamId: STREAM,
        keyGeneration: 0,
        recipientKeyId: KEY_ID,
        privateKey: uik.privateKey,
      }),
      resolveStreamKey({
        workspaceId: WS,
        streamId: STREAM,
        keyGeneration: 0,
        recipientKeyId: KEY_ID,
        privateKey: uik.privateKey,
      }),
    ])

    expect(a).toEqual(ssk)
    expect(b).toEqual(ssk)
    expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe("rekeyStream", () => {
  it("wraps a fresh SSK to the owner + every actor recipient and POSTs the batch at the next generation", async () => {
    const owner = await generateUIK()
    const bot = await generateUIK()
    const roll = vi.spyOn(e2eKeyWrapsApi, "roll").mockResolvedValue(undefined)

    await rekeyStream({
      workspaceId: WS,
      streamId: STREAM,
      nextGeneration: 1,
      ownerKeyId: KEY_ID,
      ownerPublicKey: owner.publicKey,
      actorRecipients: [{ recipientKeyId: "bik_1", recipientKind: "bot", publicKey: bytesToBase64(bot.publicKey) }],
    })

    expect(roll).toHaveBeenCalledTimes(1)
    const [, , input] = roll.mock.calls[0]!
    expect(input.keyGeneration).toBe(1)
    expect(input.wraps.map((w) => `${w.recipientKind}:${w.recipientKeyId}`).sort()).toEqual([
      "bot:bik_1",
      "user:e2ek_alice",
    ])

    // Both wraps must open to the *same* fresh SSK, each under its own
    // (stream, generation, recipient) AAD — proving the roll is decryptable by
    // every recipient and bound so the server can't relocate a wrap row.
    const ownerWrap = input.wraps.find((w) => w.recipientKeyId === KEY_ID)!
    const botWrap = input.wraps.find((w) => w.recipientKeyId === "bik_1")!
    const ownerKey = await unwrapStreamKey({
      enc: base64ToBytes(ownerWrap.wrapEnc),
      ct: base64ToBytes(ownerWrap.wrapCt),
      recipientPrivateKey: owner.privateKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 1, recipientKeyId: KEY_ID }),
    })
    const botKey = await unwrapStreamKey({
      enc: base64ToBytes(botWrap.wrapEnc),
      ct: base64ToBytes(botWrap.wrapCt),
      recipientPrivateKey: bot.privateKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 1, recipientKeyId: "bik_1" }),
    })
    expect(ownerKey).toEqual(botKey)
  })

  it("should mint an SSK different from the prior generation when rekeying", async () => {
    const owner = await generateUIK()
    const priorKey = generateStreamKey()
    putStreamKey(WS, STREAM, 0, priorKey)
    const roll = vi.spyOn(e2eKeyWrapsApi, "roll").mockResolvedValue(undefined)

    await rekeyStream({
      workspaceId: WS,
      streamId: STREAM,
      nextGeneration: 1,
      ownerKeyId: KEY_ID,
      ownerPublicKey: owner.publicKey,
      actorRecipients: [],
    })

    const [, , input] = roll.mock.calls[0]!
    const ownerWrap = input.wraps.find((w) => w.recipientKeyId === KEY_ID)!
    const rolledKey = await unwrapStreamKey({
      enc: base64ToBytes(ownerWrap.wrapEnc),
      ct: base64ToBytes(ownerWrap.wrapCt),
      recipientPrivateKey: owner.privateKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 1, recipientKeyId: KEY_ID }),
    })
    expect(bytesToBase64(rolledKey)).not.toBe(bytesToBase64(priorKey))
  })
})

describe("putStreamKey + resolveCurrentStreamKey", () => {
  it("serves a seeded current-generation key without hitting the network", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    const spy = vi.spyOn(e2eKeyWrapsApi, "get")

    putStreamKey(WS, STREAM, 0, ssk)
    const current = await resolveCurrentStreamKey({
      workspaceId: WS,
      streamId: STREAM,
      recipientKeyId: KEY_ID,
      privateKey: uik.privateKey,
    })

    expect(current).toEqual({ keyGeneration: 0, key: ssk })
    expect(spy).not.toHaveBeenCalled()
  })
})

describe("computeMissingActorWraps", () => {
  const eik = { recipientKeyId: "eik_fresh", recipientKind: "enclave" as const, publicKey: "AA==" }
  const bik = { recipientKeyId: "bik_fresh", recipientKind: "bot" as const, publicKey: "AA==" }
  const wrap = (keyGeneration: number, recipientKeyId: string, recipientKind: "user" | "enclave" | "bot") => ({
    keyGeneration,
    recipientKeyId,
    recipientKind,
    wrapEnc: "ZW5j",
    wrapCt: "Y3Q=",
  })

  it("returns nothing when every live actor key has its current wrap and no older enclave generations exist", () => {
    const missing = computeMissingActorWraps({
      currentKeyGeneration: 0,
      wraps: [wrap(0, "eik_fresh", "enclave")],
      liveActorRecipients: [eik],
    })
    expect(missing).toEqual([])
  })

  // E2EE-7: a restart after a key roll orphans the enclave's OLDER generations
  // too — a parked turn or digest sealed under them is unreadable until the
  // fresh EIK gets those wraps back.
  it("flags the enclave's already-held older generations, but never a bot's", () => {
    const missing = computeMissingActorWraps({
      currentKeyGeneration: 2,
      wraps: [
        // The dead keys' wraps prove which generations each actor held.
        wrap(0, "eik_dead", "enclave"),
        wrap(1, "eik_dead", "enclave"),
        wrap(1, "bik_dead", "bot"),
        wrap(2, "eik_fresh", "enclave"),
        wrap(2, "bik_fresh", "bot"),
        // The owner's user wraps must not count as actor-held generations.
        wrap(0, "e2ek_owner", "user"),
      ],
      liveActorRecipients: [eik, bik],
    })
    expect(missing).toEqual([
      { recipient: eik, keyGeneration: 0 },
      { recipient: eik, keyGeneration: 1 },
    ])
  })
})

describe("reviveStaleActorWraps", () => {
  it("re-wraps the current SSK to a live actor key that is missing its wrap (enclave restart)", async () => {
    const owner = await generateUIK()
    const enclave = await generateUIK() // stands in for the fresh EIK's X25519 pair
    const ssk = generateStreamKey()
    const ownerWrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: owner.publicKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 0, recipientKeyId: KEY_ID }),
    })
    vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
      currentKeyGeneration: 0,
      wraps: [
        {
          keyGeneration: 0,
          recipientKeyId: KEY_ID,
          recipientKind: "user",
          wrapEnc: bytesToBase64(ownerWrap.enc),
          wrapCt: bytesToBase64(ownerWrap.ct),
        },
        // The dead EIK's wrap is still on file — it must not mask the missing one.
        { keyGeneration: 0, recipientKeyId: "eik_dead", recipientKind: "enclave", wrapEnc: "ZW5j", wrapCt: "Y3Q=" },
      ],
      ownerUserId: "user_owner",
      liveActorRecipients: [
        { recipientKeyId: "eik_fresh", recipientKind: "enclave", publicKey: bytesToBase64(enclave.publicKey) },
      ],
    })
    const revive = vi.spyOn(e2eKeyWrapsApi, "reviveActorWraps").mockResolvedValue(undefined)

    const result = await reviveStaleActorWraps({
      workspaceId: WS,
      streamId: STREAM,
      userId: "user_owner",
      ownerKeyId: KEY_ID,
      ownerPrivateKey: owner.privateKey,
    })

    expect(result).toBe("revived")
    const [, , input] = revive.mock.calls[0]!
    expect(input.keyGeneration).toBe(0)
    expect(input.wraps.map((w) => `${w.recipientKind}:${w.recipientKeyId}`)).toEqual(["enclave:eik_fresh"])

    // The posted wrap must open to the SAME current SSK under the fresh EIK's
    // key, bound to (stream, generation, recipient) — i.e. the new enclave
    // instance gets exactly the access the old one had.
    const revived = await unwrapStreamKey({
      enc: base64ToBytes(input.wraps[0]!.wrapEnc),
      ct: base64ToBytes(input.wraps[0]!.wrapCt),
      recipientPrivateKey: enclave.privateKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 0, recipientKeyId: "eik_fresh" }),
    })
    expect(revived).toEqual(ssk)
  })
})

describe("lifecycle guard (lock / account switch)", () => {
  const OWNER = "user_owner"

  async function wrapsResponse(uik: UserIdentityKey, ssk: Uint8Array) {
    const wrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: uik.publicKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 0, recipientKeyId: KEY_ID }),
    })
    return {
      currentKeyGeneration: 0,
      wraps: [
        {
          keyGeneration: 0,
          recipientKeyId: KEY_ID,
          recipientKind: "user" as const,
          wrapEnc: bytesToBase64(wrap.enc),
          wrapCt: bytesToBase64(wrap.ct),
        },
      ],
      ownerUserId: OWNER,
      liveActorRecipients: [],
    }
  }

  /** A wrap fetch this test resolves by hand, so a clear can land mid-flight. */
  function gatedGet<T>() {
    let release!: (value: T) => void
    const gate = new Promise<T>((resolve) => {
      release = resolve
    })
    // Re-spying the same method returns the same spy, history and all — reset it
    // so a count means "since this fetch was armed".
    const spy = vi.spyOn(e2eKeyWrapsApi, "get").mockReturnValue(gate as never)
    spy.mockClear()
    return { release, spy }
  }

  it("returns no key and caches nothing when the fetch resolves after a clear", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    const payload = await wrapsResponse(uik, ssk)
    const { release } = gatedGet<typeof payload>()

    const pending = resolveStreamKey({
      workspaceId: WS,
      streamId: STREAM,
      keyGeneration: 0,
      recipientKeyId: KEY_ID,
      privateKey: uik.privateKey,
    })
    clearStreamKeyCache()
    release(payload)

    expect(await pending).toBeNull()

    // Nothing was written back, so the next resolve has to go to the network
    // again — which now fails, proving the SSK did not survive the clear.
    vi.spyOn(e2eKeyWrapsApi, "get").mockRejectedValue(new Error("offline"))
    await expect(
      resolveStreamKey({
        workspaceId: WS,
        streamId: STREAM,
        keyGeneration: 0,
        recipientKeyId: KEY_ID,
        privateKey: uik.privateKey,
      })
    ).rejects.toThrow("offline")
  })

  it("keeps the replacement fetch registered when a cleared one settles under it", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    const payload = await wrapsResponse(uik, ssk)
    const first = gatedGet<typeof payload>()

    const input = {
      workspaceId: WS,
      streamId: STREAM,
      keyGeneration: 0,
      recipientKeyId: KEY_ID,
      privateKey: uik.privateKey,
    }
    const stale = resolveStreamKey(input)
    clearStreamKeyCache()

    const second = gatedGet<typeof payload>()
    const live = resolveStreamKey(input)
    // A third caller must join the live fetch, not open a second one.
    const joined = resolveStreamKey(input)

    first.release(payload)
    expect(await stale).toBeNull()

    second.release(payload)
    expect(await live).not.toBeNull()
    expect(await joined).toBe(await live)
    expect(second.spy).toHaveBeenCalledTimes(1)
  })
})
