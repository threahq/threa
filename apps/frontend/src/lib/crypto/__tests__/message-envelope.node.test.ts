import { decryptOpts } from "@/test/decrypt-opts"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  buildWrapAad,
  bytesToBase64,
  encryptPayload,
  generateStreamKey,
  serializeSealedPayload,
  wrapStreamKey,
} from "@threahq/crypto"
import { generateUIK } from "../keys"
import {
  parseSealedPayload,
  sealStreamMessage,
  sealStreamName,
  tryDecryptMessagePayload,
  tryOpenStreamName,
} from "../message-envelope"
import { clearStreamKeyCache } from "../stream-key-cache"
import type { AttachmentRef } from "../attachment-crypto"
import { e2eKeyWrapsApi } from "@/api/e2e-key-wraps"

const WS = "ws_1"
const STREAM = "stream_01"
const SENDER = "usr_alice"
const MSG = "msg_01"
const KEY_ID = "e2ek_alice"
const SEALED_FOR = { messageIds: [MSG], senderId: SENDER }

beforeEach(() => {
  clearStreamKeyCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function stubOwnerWrap(ssk: Uint8Array, publicKey: Uint8Array, recipientKeyId = KEY_ID): Promise<void> {
  const wrap = await wrapStreamKey({
    key: ssk,
    recipientPublicKey: publicKey,
    aad: buildWrapAad({ streamId: STREAM, keyGeneration: 0, recipientKeyId }),
  })
  vi.spyOn(e2eKeyWrapsApi, "get").mockResolvedValue({
    currentKeyGeneration: 0,
    ownerUserId: "user_owner",
    liveActorRecipients: [],
    wraps: [
      {
        keyGeneration: 0,
        recipientKeyId,
        recipientKind: "user",
        wrapEnc: bytesToBase64(wrap.enc),
        wrapCt: bytesToBase64(wrap.ct),
      },
    ],
  })
}

describe("sealStreamMessage + tryDecryptMessagePayload (v2 SSK loopback)", () => {
  it("round-trips markdown sealed under the SSK and opened via the resolved wrap", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubOwnerWrap(ssk, uik.publicKey)

    const sealed = await sealStreamMessage({
      contentMarkdown: "hello **world**",
      streamId: STREAM,
      messageId: MSG,
      senderId: SENDER,
      ssk,
      keyGeneration: 0,
    })
    expect(sealed.e2eVersion).toBe(2)
    expect(sealed.envelope.keyGeneration).toBe(0)

    const result = await tryDecryptMessagePayload(
      { contentMarkdown: "​", ciphertext: sealed.ciphertext, envelope: sealed.envelope, sealedFor: SEALED_FOR },
      decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: STREAM })
    )
    expect(result?.contentMarkdown).toBe("hello **world**")
    expect(result?.contentJson).toBeDefined()
  })

  it("returns null when the viewer holds no wrap for the message generation", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubOwnerWrap(ssk, uik.publicKey, "e2ek_someone_else")

    const sealed = await sealStreamMessage({
      contentMarkdown: "secret",
      streamId: STREAM,
      messageId: MSG,
      senderId: SENDER,
      ssk,
      keyGeneration: 0,
    })

    const result = await tryDecryptMessagePayload(
      { contentMarkdown: "​", ciphertext: sealed.ciphertext, envelope: sealed.envelope, sealedFor: SEALED_FOR },
      decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: STREAM })
    )
    expect(result).toBeNull()
  })

  it("returns null when the ciphertext is tampered (AEAD auth fails)", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubOwnerWrap(ssk, uik.publicKey)

    const sealed = await sealStreamMessage({
      contentMarkdown: "hello",
      streamId: STREAM,
      messageId: MSG,
      senderId: SENDER,
      ssk,
      keyGeneration: 0,
    })
    const tampered = `${sealed.ciphertext.slice(0, -4)}AAAA`

    const result = await tryDecryptMessagePayload(
      { contentMarkdown: "​", ciphertext: tampered, envelope: sealed.envelope, sealedFor: SEALED_FOR },
      decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: STREAM })
    )
    expect(result).toBeNull()
  })
})

describe("tryDecryptMessagePayload — checks which message, sender and stream a ciphertext was sealed for", () => {
  async function sealedIn(overrides: { streamId?: string; messageId?: string; senderId?: string }) {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubOwnerWrap(ssk, uik.publicKey)
    const sealed = await sealStreamMessage({
      contentMarkdown: "the plan",
      streamId: overrides.streamId ?? STREAM,
      messageId: overrides.messageId ?? MSG,
      senderId: overrides.senderId ?? SENDER,
      ssk,
      keyGeneration: 0,
    })
    const open = (sealedFor: { messageIds: string[]; senderId: string }) =>
      tryDecryptMessagePayload(
        { contentMarkdown: "", ciphertext: sealed.ciphertext, envelope: sealed.envelope, sealedFor },
        decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: STREAM })
      )
    return { open }
  }

  it("should open a ciphertext on the row it was sealed for", async () => {
    const { open } = await sealedIn({})
    expect((await open(SEALED_FOR))?.contentMarkdown).toBe("the plan")
  })

  it("should open a ciphertext sealed for the row's client message id", async () => {
    const { open } = await sealedIn({ messageId: "msg_client_01" })
    expect((await open({ messageIds: ["msg_server_01", "msg_client_01"], senderId: SENDER }))?.contentMarkdown).toBe(
      "the plan"
    )
  })

  it("should refuse a ciphertext moved onto another message", async () => {
    const { open } = await sealedIn({})
    expect(await open({ messageIds: ["msg_02"], senderId: SENDER })).toBeNull()
  })

  it("should refuse a ciphertext shown under another sender", async () => {
    const { open } = await sealedIn({})
    expect(await open({ messageIds: [MSG], senderId: "usr_mallory" })).toBeNull()
  })

  it("should refuse a ciphertext sealed for another stream under the same key", async () => {
    const { open } = await sealedIn({ streamId: "stream_elsewhere" })
    expect(await open(SEALED_FOR)).toBeNull()
  })
})

describe("tryDecryptMessagePayload — thread inherits the root's SSK (resolve against root)", () => {
  const THREAD = "stream_thread_01"

  async function stubRootOnlyWrap(ssk: Uint8Array, publicKey: Uint8Array): Promise<void> {
    const wrap = await wrapStreamKey({
      key: ssk,
      recipientPublicKey: publicKey,
      aad: buildWrapAad({ streamId: STREAM, keyGeneration: 0, recipientKeyId: KEY_ID }),
    })
    vi.spyOn(e2eKeyWrapsApi, "get").mockImplementation(async (_ws: string, sid: string) => ({
      currentKeyGeneration: 0,
      ownerUserId: "user_owner",
      liveActorRecipients: [],
      wraps:
        sid === STREAM
          ? [
              {
                keyGeneration: 0,
                recipientKeyId: KEY_ID,
                recipientKind: "user" as const,
                wrapEnc: bytesToBase64(wrap.enc),
                wrapCt: bytesToBase64(wrap.ct),
              },
            ]
          : [],
    }))
  }

  it("decrypts a thread message when rootStreamId points at the key-bearing root", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubRootOnlyWrap(ssk, uik.publicKey)

    const sealed = await sealStreamMessage({
      contentMarkdown: "sealed in a thread",
      streamId: STREAM,
      messageId: MSG,
      senderId: SENDER,
      ssk,
      keyGeneration: 0,
    })

    const result = await tryDecryptMessagePayload(
      { contentMarkdown: "​", ciphertext: sealed.ciphertext, envelope: sealed.envelope, sealedFor: SEALED_FOR },
      decryptOpts({
        privateKey: uik.privateKey,
        recipientKeyId: KEY_ID,
        workspaceId: WS,
        streamId: THREAD,
        rootStreamId: STREAM,
      })
    )
    expect(result?.contentMarkdown).toBe("sealed in a thread")
  })

  it("returns null for a thread message when resolved against the thread id (the #793 bug)", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubRootOnlyWrap(ssk, uik.publicKey)

    const sealed = await sealStreamMessage({
      contentMarkdown: "sealed in a thread",
      streamId: STREAM,
      messageId: MSG,
      senderId: SENDER,
      ssk,
      keyGeneration: 0,
    })

    const result = await tryDecryptMessagePayload(
      { contentMarkdown: "​", ciphertext: sealed.ciphertext, envelope: sealed.envelope, sealedFor: SEALED_FOR },
      decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: THREAD })
    )
    expect(result).toBeNull()
  })
})

describe("sealStreamName + tryOpenStreamName (sealed stream name loopback)", () => {
  it("round-trips a name sealed under the SSK and opened via the resolved wrap", async () => {
    const uik = await generateUIK()
    const ssk = generateStreamKey()
    await stubOwnerWrap(ssk, uik.publicKey)

    const sealed = await sealStreamName({ name: "Therapy notes", streamId: STREAM, ssk, keyGeneration: 0 })
    expect(sealed.envelope.keyGeneration).toBe(0)

    const name = await tryOpenStreamName(
      { ciphertext: sealed.ciphertext, envelope: sealed.envelope },
      decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: STREAM })
    )
    expect(name).toBe("Therapy notes")
  })
})

describe("tryDecryptMessagePayload (v1 fan-out read-compat)", () => {
  it("still unwraps a legacy per-message recipient envelope", async () => {
    const uik = await generateUIK()
    const { envelope } = await encryptPayload({
      payload: "legacy message",
      recipients: [{ recipientKeyId: KEY_ID, publicKey: uik.publicKey }],
      aad: new TextEncoder().encode("aad"),
    })

    const result = await tryDecryptMessagePayload(
      { contentMarkdown: "​", ciphertext: envelope.ciphertext, envelope, sealedFor: SEALED_FOR },
      decryptOpts({ privateKey: uik.privateKey, recipientKeyId: KEY_ID, workspaceId: WS, streamId: STREAM })
    )
    expect(result?.contentMarkdown).toBe("legacy message")
  })
})

describe("parseSealedPayload", () => {
  const refs: AttachmentRef[] = [
    { attachmentId: "attach_1", key: "a2V5", iv: "aXY=", filename: "Q3.xlsx", mimeType: "x", sizeBytes: 1 },
  ]

  it("extracts contentMarkdown and refs from the versioned wrapper", () => {
    const wrapper = JSON.stringify({ __e2ePayload: 1, contentMarkdown: "see attached", attachmentRefs: refs })
    expect(parseSealedPayload(wrapper)).toEqual({
      contentMarkdown: "see attached",
      attachmentRefs: refs,
      sources: [],
      draftContentJson: null,
    })
  })

  it("round-trips a draft's lossless contentJson and drops a non-doc one (Stage 4e)", () => {
    const contentJson = {
      type: "doc",
      content: [{ type: "slashCommand", attrs: { name: "aside", clientActionId: "aside" } }],
    }
    const wrapper = serializeSealedPayload("/aside", { draftContentJson: contentJson })
    expect(parseSealedPayload(wrapper)).toEqual({
      contentMarkdown: "/aside",
      attachmentRefs: [],
      sources: [],
      draftContentJson: contentJson,
    })
    const bad = JSON.stringify({
      __e2ePayload: 1,
      contentMarkdown: "x",
      attachmentRefs: [],
      draftContentJson: { type: "paragraph" },
    })
    expect(parseSealedPayload(bad).draftContentJson).toBeNull()
  })
})
