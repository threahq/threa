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
  getStreamKeyWraps,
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

describe("one key-wrap fetch per stream", () => {
  async function ownerWrap(uik: UserIdentityKey, ssk: Uint8Array, keyGeneration: number) {
    const wrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: uik.publicKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration, recipientKeyId: KEY_ID }),
    })
    return {
      keyGeneration,
      recipientKeyId: KEY_ID,
      recipientKind: "user" as const,
      wrapEnc: bytesToBase64(wrap.enc),
      wrapCt: bytesToBase64(wrap.ct),
    }
  }

  it("should fetch wraps once when opening and sending across three key generations, and again only on refresh", async () => {
    const owner = await generateUIK()
    const ssks = [generateStreamKey(), generateStreamKey(), generateStreamKey()]
    const wraps = await Promise.all(ssks.map((ssk, generation) => ownerWrap(owner, ssk, generation)))
    const get = vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
      currentKeyGeneration: 2,
      wraps: [
        ...wraps,
        { keyGeneration: 2, recipientKeyId: "eik_live", recipientKind: "enclave", wrapEnc: "ZW5j", wrapCt: "Y3Q=" },
      ],
      ownerUserId: "user_owner",
      liveActorRecipients: [{ recipientKeyId: "eik_live", recipientKind: "enclave", publicKey: "cHVi" }],
    })
    const input = { workspaceId: WS, streamId: STREAM, recipientKeyId: KEY_ID, privateKey: owner.privateKey }

    await getStreamKeyWraps(WS, STREAM)
    const opened = await Promise.all([0, 1, 2].map((keyGeneration) => resolveStreamKey({ ...input, keyGeneration })))
    const current = await resolveCurrentStreamKey(input)
    const revived = await reviveStaleActorWraps({
      workspaceId: WS,
      streamId: STREAM,
      userId: "user_owner",
      ownerKeyId: KEY_ID,
      ownerPrivateKey: owner.privateKey,
    })

    expect(opened).toEqual(ssks)
    expect(current).toEqual({ keyGeneration: 2, key: ssks[2] })
    expect(revived).toBe("none-missing")
    expect(get).toHaveBeenCalledTimes(1)

    await getStreamKeyWraps(WS, STREAM, { refresh: true })
    await resolveCurrentStreamKey(input)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("should re-wrap for a new actor key on the next send when a refresh reveals it", async () => {
    const owner = await generateUIK()
    const enclave = await generateUIK()
    const ssk = generateStreamKey()
    const base = { currentKeyGeneration: 0, wraps: [await ownerWrap(owner, ssk, 0)], ownerUserId: "user_owner" }
    vi.spyOn(e2eKeyWrapsApi, "get")
      .mockResolvedValueOnce({ ...base, liveActorRecipients: [] })
      .mockResolvedValueOnce({
        ...base,
        liveActorRecipients: [
          { recipientKeyId: "eik_rotated", recipientKind: "enclave", publicKey: bytesToBase64(enclave.publicKey) },
        ],
      })
    const revive = vi.spyOn(e2eKeyWrapsApi, "reviveActorWraps").mockResolvedValue(undefined)
    const send = () =>
      reviveStaleActorWraps({
        workspaceId: WS,
        streamId: STREAM,
        userId: "user_owner",
        ownerKeyId: KEY_ID,
        ownerPrivateKey: owner.privateKey,
      })

    expect(await send()).toBe("none-missing")
    await getStreamKeyWraps(WS, STREAM, { refresh: true })

    expect(await send()).toBe("revived")
    const [, , body] = revive.mock.calls[0]!
    expect(body.wraps.map((w) => w.recipientKeyId)).toEqual(["eik_rotated"])
  })

  it("should seal under the newer generation when a refresh reveals a rekey from another device", async () => {
    const owner = await generateUIK()
    const ssks = [generateStreamKey(), generateStreamKey()]
    const [first, second] = await Promise.all(ssks.map((ssk, generation) => ownerWrap(owner, ssk, generation)))
    const base = { ownerUserId: "user_owner", liveActorRecipients: [] }
    vi.spyOn(e2eKeyWrapsApi, "get")
      .mockResolvedValueOnce({ ...base, currentKeyGeneration: 0, wraps: [first!] })
      .mockResolvedValueOnce({ ...base, currentKeyGeneration: 1, wraps: [first!, second!] })
    const input = { workspaceId: WS, streamId: STREAM, recipientKeyId: KEY_ID, privateKey: owner.privateKey }

    expect(await resolveCurrentStreamKey(input)).toEqual({ keyGeneration: 0, key: ssks[0] })
    await getStreamKeyWraps(WS, STREAM, { refresh: true })

    expect(await resolveCurrentStreamKey(input)).toEqual({ keyGeneration: 1, key: ssks[1] })
  })

  it("should ignore an in-flight fetch that resolves after a rekey", async () => {
    const owner = await generateUIK()
    const ssk = generateStreamKey()
    const stale = {
      currentKeyGeneration: 0,
      wraps: [await ownerWrap(owner, ssk, 0)],
      ownerUserId: "user_owner",
      liveActorRecipients: [],
    }
    let release!: (value: typeof stale) => void
    const get = vi
      .spyOn(e2eKeyWrapsApi, "get")
      .mockReturnValueOnce(new Promise((resolve) => (release = resolve)))
      .mockResolvedValue({ ...stale, currentKeyGeneration: 1 })
    vi.spyOn(e2eKeyWrapsApi, "roll").mockResolvedValue(undefined)
    const input = { workspaceId: WS, streamId: STREAM, recipientKeyId: KEY_ID, privateKey: owner.privateKey }

    const inflight = getStreamKeyWraps(WS, STREAM)
    await rekeyStream({
      workspaceId: WS,
      streamId: STREAM,
      nextGeneration: 1,
      ownerKeyId: KEY_ID,
      ownerPublicKey: owner.publicKey,
      actorRecipients: [],
    })
    release(stale)
    await inflight

    expect((await resolveCurrentStreamKey(input))?.keyGeneration).toBe(1)
    expect((await getStreamKeyWraps(WS, STREAM)).currentKeyGeneration).toBe(1)
    expect(get).toHaveBeenCalledTimes(2)
  })

  it("should refetch once when a message names a generation newer than the cached wraps", async () => {
    const owner = await generateUIK()
    const ssks = [generateStreamKey(), generateStreamKey()]
    const [first, second] = await Promise.all(ssks.map((ssk, generation) => ownerWrap(owner, ssk, generation)))
    const base = { ownerUserId: "user_owner", liveActorRecipients: [] }
    const get = vi
      .spyOn(e2eKeyWrapsApi, "get")
      .mockResolvedValueOnce({ ...base, currentKeyGeneration: 0, wraps: [first!] })
      .mockResolvedValueOnce({ ...base, currentKeyGeneration: 1, wraps: [first!, second!] })
    const input = { workspaceId: WS, streamId: STREAM, recipientKeyId: KEY_ID, privateKey: owner.privateKey }

    expect(await resolveStreamKey({ ...input, keyGeneration: 0 })).toEqual(ssks[0])
    expect(await resolveStreamKey({ ...input, keyGeneration: 1 })).toEqual(ssks[1])
    expect(get).toHaveBeenCalledTimes(2)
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

  it("should flag the current generation for a bot made the agent while the owner's keys were locked", () => {
    const missing = computeMissingActorWraps({
      currentKeyGeneration: 0,
      wraps: [wrap(0, "e2ek_owner", "user")],
      liveActorRecipients: [bik],
    })
    expect(missing).toEqual([{ recipient: bik, keyGeneration: 0 }])
  })

  it("flags the enclave's already-held older generations, but never a bot's", () => {
    const missing = computeMissingActorWraps({
      currentKeyGeneration: 2,
      wraps: [
        wrap(0, "eik_dead", "enclave"),
        wrap(1, "eik_dead", "enclave"),
        wrap(1, "bik_dead", "bot"),
        wrap(2, "eik_fresh", "enclave"),
        wrap(2, "bik_fresh", "bot"),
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
    const enclave = await generateUIK()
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

  function gatedGet<T>() {
    let release!: (value: T) => void
    const gate = new Promise<T>((resolve) => {
      release = resolve
    })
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
    const joined = resolveStreamKey(input)

    first.release(payload)
    expect(await stale).toBeNull()

    second.release(payload)
    expect(await live).not.toBeNull()
    expect(await joined).toBe(await live)
    expect(second.spy).toHaveBeenCalledTimes(1)
  })
})
