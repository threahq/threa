import { describe, expect, it } from "vitest"
import {
  decryptPayload,
  decryptPayloadAsString,
  encryptPayload,
  buildMessageAad,
  ENVELOPE_VERSION,
  isMessageAadFor,
} from "../envelope"
import { exportPublicKey, generateKeyPair } from "../hpke"
import { bytesToBase64, utf8Decode, utf8Encode } from "../encoding"

async function makeRecipient(keyId: string) {
  const pair = await generateKeyPair()
  const publicKey = await exportPublicKey(pair.publicKey)
  return { keyId, publicKey, privateKey: pair.privateKey }
}

describe("envelope round-trip", () => {
  it("encrypts and decrypts a UTF-8 payload for a single recipient", async () => {
    const alice = await makeRecipient("e2ek_alice")
    const aad = buildMessageAad({ streamId: "stream_1", messageId: "msg_1", senderId: "usr_1" })

    const { envelope } = await encryptPayload({
      payload: "hello secret world",
      recipients: [{ recipientKeyId: alice.keyId, publicKey: alice.publicKey }],
      aad,
    })

    expect(envelope.v).toBe(ENVELOPE_VERSION)
    expect(envelope.recipients).toHaveLength(1)
    expect(envelope.recipients[0]!.recipientKeyId).toBe("e2ek_alice")

    const decoded = await decryptPayloadAsString({
      envelope,
      privateKey: alice.privateKey,
      recipientKeyId: "e2ek_alice",
    })
    expect(decoded).toBe("hello secret world")
  })

  it("delivers the same plaintext to every recipient when sealed to multiple keys", async () => {
    const alice = await makeRecipient("e2ek_alice")
    const bot = await makeRecipient("brk_pi")
    const aad = buildMessageAad({ streamId: "stream_1", messageId: "msg_1", senderId: "usr_1" })

    const { envelope } = await encryptPayload({
      payload: utf8Encode('{"contentMarkdown":"hi"}'),
      recipients: [
        { recipientKeyId: alice.keyId, publicKey: alice.publicKey },
        { recipientKeyId: bot.keyId, publicKey: bot.publicKey },
      ],
      aad,
    })

    expect(envelope.recipients).toHaveLength(2)

    const aliceBytes = await decryptPayload({
      envelope,
      privateKey: alice.privateKey,
      recipientKeyId: alice.keyId,
    })
    const botBytes = await decryptPayload({
      envelope,
      privateKey: bot.privateKey,
      recipientKeyId: bot.keyId,
    })
    expect(utf8Decode(aliceBytes)).toBe('{"contentMarkdown":"hi"}')
    expect(utf8Decode(botBytes)).toBe('{"contentMarkdown":"hi"}')
  })

  it("rejects decrypt when AAD is forged (envelope ID-binding tampered)", async () => {
    const alice = await makeRecipient("e2ek_alice")
    const aad = buildMessageAad({ streamId: "stream_1", messageId: "msg_1", senderId: "usr_1" })

    const { envelope } = await encryptPayload({
      payload: "tamper test",
      recipients: [{ recipientKeyId: alice.keyId, publicKey: alice.publicKey }],
      aad,
    })

    const tampered = {
      ...envelope,
      aad: btoa("stream_evil|msg_evil|usr_evil"),
    }
    await expect(
      decryptPayload({
        envelope: tampered,
        privateKey: alice.privateKey,
        recipientKeyId: alice.keyId,
      })
    ).rejects.toThrow()
  })

  it("rejects an envelope with an unknown protocol version", async () => {
    const alice = await makeRecipient("e2ek_alice")
    const { envelope } = await encryptPayload({
      payload: "v",
      recipients: [{ recipientKeyId: alice.keyId, publicKey: alice.publicKey }],
    })
    await expect(
      decryptPayload({
        envelope: { ...envelope, v: 99 },
        privateKey: alice.privateKey,
        recipientKeyId: alice.keyId,
      })
    ).rejects.toThrow(/Unsupported envelope version/)
  })
})

describe("isMessageAadFor", () => {
  const sealedFor = bytesToBase64(
    buildMessageAad({ streamId: "stream_root", messageId: "msg_client", senderId: "usr_1" })
  )
  const binding = { streamId: "stream_root", messageIds: ["msg_server", "msg_client"], senderId: "usr_1" }

  it("should accept when the AAD names the row's stream, sender and its client message id", () => {
    expect(isMessageAadFor(sealedFor, binding)).toBe(true)
  })

  it("should accept when the AAD names the row's own message id", () => {
    const aad = bytesToBase64(buildMessageAad({ streamId: "stream_root", messageId: "msg_server", senderId: "usr_1" }))
    expect(isMessageAadFor(aad, binding)).toBe(true)
  })

  it("should refuse when the ciphertext was sealed for another message", () => {
    expect(isMessageAadFor(sealedFor, { ...binding, messageIds: ["msg_other"] })).toBe(false)
  })

  it("should refuse when the ciphertext was sealed by another sender", () => {
    expect(isMessageAadFor(sealedFor, { ...binding, senderId: "usr_2" })).toBe(false)
  })

  it("should refuse when the ciphertext was sealed for another stream", () => {
    expect(isMessageAadFor(sealedFor, { ...binding, streamId: "stream_other" })).toBe(false)
  })

  it("should refuse when the expected sender or stream is empty", () => {
    const blank = bytesToBase64(buildMessageAad({ streamId: "stream_root", messageId: "msg_client", senderId: "" }))
    expect(isMessageAadFor(blank, { ...binding, senderId: "" })).toBe(false)
  })

  it("should refuse an AAD that is not base64", () => {
    expect(isMessageAadFor("not base64!", binding)).toBe(false)
  })
})
