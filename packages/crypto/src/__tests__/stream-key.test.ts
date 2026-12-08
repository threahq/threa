import { describe, expect, it } from "vitest"
import { ATTACHMENT_AAD } from "../attachment"
import { bytesToBase64, utf8Decode } from "../encoding"
import { buildMessageAad } from "../envelope"
import { exportPublicKey, generateKeyPair } from "../hpke"
import {
  buildDecisionAad,
  buildDecisionNoteAad,
  buildNameAad,
  buildSummaryAad,
  buildWrapAad,
  generateStreamKey,
  openMessage,
  openMessageAsString,
  sealMessage,
  STREAM_ENVELOPE_VERSION,
  unwrapStreamKey,
  wrapStreamKey,
} from "../stream-key"

const MSG_AAD = buildMessageAad({ streamId: "stream_1", messageId: "msg_1", senderId: "usr_1" })
const WRAP_AAD = buildWrapAad({ streamId: "stream_1", keyGeneration: 1, recipientKeyId: "uik_alice" })

async function makeRecipient() {
  const pair = await generateKeyPair()
  const publicKey = await exportPublicKey(pair.publicKey)
  return { publicKey, privateKey: pair.privateKey }
}

describe("buildNameAad", () => {
  it("is disjoint from a wrap AAD with the same stream + generation", () => {
    const name = buildNameAad({ streamId: "stream_1", keyGeneration: 1 })
    const wrap = buildWrapAad({ streamId: "stream_1", keyGeneration: 1, recipientKeyId: "uik_alice" })
    expect(utf8Decode(name)).not.toBe(utf8Decode(wrap))
  })

  it("rejects an empty streamId, a delimiter in the id, and a bad generation", () => {
    expect(() => buildNameAad({ streamId: "", keyGeneration: 0 })).toThrow()
    expect(() => buildNameAad({ streamId: "a|b", keyGeneration: 0 })).toThrow()
    expect(() => buildNameAad({ streamId: "stream_1", keyGeneration: -1 })).toThrow()
    expect(() => buildNameAad({ streamId: "stream_1", keyGeneration: 1.5 })).toThrow()
  })
})

describe("buildDecisionAad", () => {
  it("rejects an empty part and a delimiter in any of them", () => {
    expect(() => buildDecisionAad({ streamId: "", decisionId: "dreq_1", requesterBotId: "bot_1" })).toThrow()
    expect(() => buildDecisionAad({ streamId: "stream_1", decisionId: "", requesterBotId: "bot_1" })).toThrow()
    expect(() => buildDecisionAad({ streamId: "stream_1", decisionId: "dreq_1", requesterBotId: "" })).toThrow()
    expect(() => buildDecisionAad({ streamId: "a|b", decisionId: "dreq_1", requesterBotId: "bot_1" })).toThrow()
    expect(() => buildDecisionAad({ streamId: "stream_1", decisionId: "d|1", requesterBotId: "bot_1" })).toThrow()
    expect(() => buildDecisionAad({ streamId: "stream_1", decisionId: "dreq_1", requesterBotId: "b|1" })).toThrow()
  })

  it("seals a card that opens under its slot but rejects relocation to another card, stream or message", async () => {
    const key = generateStreamKey()
    const content = JSON.stringify({ title: "Run migrations on prod?", optionLabels: { allow: "Allow once" } })
    const { envelope, ciphertext } = await sealMessage({
      key,
      keyGeneration: 0,
      payload: content,
      aad: buildDecisionAad({ streamId: "stream_1", decisionId: "dreq_1", requesterBotId: "bot_1" }),
    })

    await expect(openMessageAsString({ key, envelope, ciphertext })).resolves.toBe(content)

    for (const aad of [
      buildDecisionAad({ streamId: "stream_1", decisionId: "dreq_2", requesterBotId: "bot_1" }),
      buildDecisionAad({ streamId: "stream_1", decisionId: "dreq_1", requesterBotId: "bot_2" }),
      buildDecisionAad({ streamId: "stream_2", decisionId: "dreq_1", requesterBotId: "bot_1" }),
      buildDecisionNoteAad({ streamId: "stream_1", decisionId: "dreq_1", decidedBy: "bot_1" }),
      MSG_AAD,
    ]) {
      const moved = { ...envelope, aad: bytesToBase64(aad) }
      await expect(openMessageAsString({ key, envelope: moved, ciphertext })).rejects.toThrow()
    }
  })
})

describe("buildDecisionNoteAad", () => {
  it("rejects an empty part and a delimiter in any of them", () => {
    expect(() => buildDecisionNoteAad({ streamId: "stream_1", decisionId: "dreq_1", decidedBy: "" })).toThrow()
    expect(() => buildDecisionNoteAad({ streamId: "stream_1", decisionId: "dreq_1", decidedBy: "u|1" })).toThrow()
  })

  it("rejects a note re-presented as another member's answer", async () => {
    const key = generateStreamKey()
    const { envelope, ciphertext } = await sealMessage({
      key,
      keyGeneration: 0,
      payload: "Not while the release is out.",
      aad: buildDecisionNoteAad({ streamId: "stream_1", decisionId: "dreq_1", decidedBy: "usr_1" }),
    })

    await expect(openMessageAsString({ key, envelope, ciphertext })).resolves.toBe("Not while the release is out.")

    const asOther = {
      ...envelope,
      aad: bytesToBase64(buildDecisionNoteAad({ streamId: "stream_1", decisionId: "dreq_1", decidedBy: "usr_2" })),
    }
    await expect(openMessageAsString({ key, envelope: asOther, ciphertext })).rejects.toThrow()
  })
})

describe("buildSummaryAad", () => {
  it("is disjoint from a name AAD with the same stream + generation (no ciphertext swap)", () => {
    const summary = buildSummaryAad({ streamId: "stream_1", keyGeneration: 1 })
    const name = buildNameAad({ streamId: "stream_1", keyGeneration: 1 })
    expect(utf8Decode(summary)).not.toBe(utf8Decode(name))
  })

  it("rejects an empty streamId, a delimiter in the id, and a bad generation", () => {
    expect(() => buildSummaryAad({ streamId: "", keyGeneration: 0 })).toThrow()
    expect(() => buildSummaryAad({ streamId: "a|b", keyGeneration: 0 })).toThrow()
    expect(() => buildSummaryAad({ streamId: "stream_1", keyGeneration: -1 })).toThrow()
    expect(() => buildSummaryAad({ streamId: "stream_1", keyGeneration: 1.5 })).toThrow()
  })

  it("seals a summary that opens under its slot but rejects relocation to the name or message slot", async () => {
    const key = generateStreamKey()
    const { envelope, ciphertext } = await sealMessage({
      key,
      keyGeneration: 0,
      payload: "Rolling memory of earlier turns.",
      aad: buildSummaryAad({ streamId: "stream_1", keyGeneration: 0 }),
    })

    // A faithful open (AAD on the envelope) recovers the summary.
    await expect(openMessageAsString({ key, envelope, ciphertext })).resolves.toBe("Rolling memory of earlier turns.")

    // A server that re-presents the summary ciphertext where a NAME is expected
    // (recomputing the name AAD) forges the binding; the AES-GCM tag check fails.
    const asName = { ...envelope, aad: bytesToBase64(buildNameAad({ streamId: "stream_1", keyGeneration: 0 })) }
    await expect(openMessageAsString({ key, envelope: asName, ciphertext })).rejects.toThrow()

    // Likewise relocating it onto a message slot, or onto another stream, fails.
    const asMessage = { ...envelope, aad: bytesToBase64(MSG_AAD) }
    await expect(openMessageAsString({ key, envelope: asMessage, ciphertext })).rejects.toThrow()
    const otherStream = { ...envelope, aad: bytesToBase64(buildSummaryAad({ streamId: "stream_2", keyGeneration: 0 })) }
    await expect(openMessageAsString({ key, envelope: otherStream, ciphertext })).rejects.toThrow()
  })

  it("seals a name that opens under the same slot and rejects a relocated one", async () => {
    const key = generateStreamKey()
    const { envelope, ciphertext } = await sealMessage({
      key,
      keyGeneration: 0,
      payload: "Therapy notes",
      aad: buildNameAad({ streamId: "stream_1", keyGeneration: 0 }),
    })

    // The AAD travels on the envelope, so a faithful open recovers the name.
    await expect(openMessageAsString({ key, envelope, ciphertext })).resolves.toBe("Therapy notes")

    // A server that relocates the sealed name onto another stream forges the AAD;
    // opening with the relocated binding must fail (AES-GCM tag check).
    const relocated = { ...envelope, aad: bytesToBase64(buildNameAad({ streamId: "stream_2", keyGeneration: 0 })) }
    await expect(openMessageAsString({ key, envelope: relocated, ciphertext })).rejects.toThrow()
  })
})

describe("sealMessage / openMessage round-trip", () => {
  it("seals and opens a UTF-8 string payload under the SSK", async () => {
    const key = generateStreamKey()

    const { envelope, ciphertext } = await sealMessage({
      key,
      keyGeneration: 3,
      payload: "hello stream world",
      aad: MSG_AAD,
    })

    expect(envelope.v).toBe(STREAM_ENVELOPE_VERSION)
    expect(envelope.keyGeneration).toBe(3)

    const decoded = await openMessageAsString({ key, envelope, ciphertext })
    expect(decoded).toBe("hello stream world")
  })
})

describe("sealMessage / openMessage rejection paths", () => {
  it("rejects opening with the wrong SSK", async () => {
    const key = generateStreamKey()
    const wrongKey = generateStreamKey()
    const { envelope, ciphertext } = await sealMessage({ key, keyGeneration: 1, payload: "secret", aad: MSG_AAD })

    await expect(openMessage({ key: wrongKey, envelope, ciphertext })).rejects.toThrow()
  })

  it("rejects opening when the bound AAD is forged", async () => {
    const key = generateStreamKey()
    const { envelope, ciphertext } = await sealMessage({ key, keyGeneration: 1, payload: "tamper", aad: MSG_AAD })

    const tampered = { ...envelope, aad: btoa("stream_evil|msg_evil|usr_evil") }
    await expect(openMessage({ key, envelope: tampered, ciphertext })).rejects.toThrow()
  })

  it("rejects an envelope with an unknown protocol version", async () => {
    const key = generateStreamKey()
    const { envelope, ciphertext } = await sealMessage({ key, keyGeneration: 1, payload: "v", aad: MSG_AAD })

    await expect(openMessage({ key, envelope: { ...envelope, v: 99 }, ciphertext })).rejects.toThrow(
      /Unsupported stream envelope version/
    )
  })
})

describe("wrapStreamKey / unwrapStreamKey", () => {
  it("lets two distinct recipients each recover the same SSK and open a message", async () => {
    const key = generateStreamKey()
    const alice = await makeRecipient()
    const enclave = await makeRecipient()

    const aliceAad = buildWrapAad({ streamId: "stream_1", keyGeneration: 2, recipientKeyId: "uik_alice" })
    const enclaveAad = buildWrapAad({ streamId: "stream_1", keyGeneration: 2, recipientKeyId: "eik_live" })

    const aliceWrap = await wrapStreamKey({ key, recipientPublicKey: alice.publicKey, aad: aliceAad })
    const enclaveWrap = await wrapStreamKey({ key, recipientPublicKey: enclave.publicKey, aad: enclaveAad })

    const aliceKey = await unwrapStreamKey({
      enc: aliceWrap.enc,
      ct: aliceWrap.ct,
      recipientPrivateKey: alice.privateKey,
      aad: aliceAad,
    })
    const enclaveKey = await unwrapStreamKey({
      enc: enclaveWrap.enc,
      ct: enclaveWrap.ct,
      recipientPrivateKey: enclave.privateKey,
      aad: enclaveAad,
    })

    expect(aliceKey).toEqual(key)
    expect(enclaveKey).toEqual(key)

    const msgAad = buildMessageAad({ streamId: "stream_1", messageId: "msg_1", senderId: "usr_alice" })
    const { envelope, ciphertext } = await sealMessage({ key, keyGeneration: 2, payload: "shared secret", aad: msgAad })

    expect(await openMessageAsString({ key: aliceKey, envelope, ciphertext })).toBe("shared secret")
    expect(await openMessageAsString({ key: enclaveKey, envelope, ciphertext })).toBe("shared secret")
  })

  it("rejects unwrapping with the wrong recipient private key", async () => {
    const key = generateStreamKey()
    const alice = await makeRecipient()
    const mallory = await makeRecipient()

    const wrap = await wrapStreamKey({ key, recipientPublicKey: alice.publicKey, aad: WRAP_AAD })
    await expect(
      unwrapStreamKey({ enc: wrap.enc, ct: wrap.ct, recipientPrivateKey: mallory.privateKey, aad: WRAP_AAD })
    ).rejects.toThrow()
  })

  it("rejects unwrapping when the wrap AAD is repointed to a different slot", async () => {
    const key = generateStreamKey()
    const alice = await makeRecipient()

    const wrap = await wrapStreamKey({ key, recipientPublicKey: alice.publicKey, aad: WRAP_AAD })

    const relocated = buildWrapAad({ streamId: "stream_2", keyGeneration: 1, recipientKeyId: "uik_alice" })
    await expect(
      unwrapStreamKey({ enc: wrap.enc, ct: wrap.ct, recipientPrivateKey: alice.privateKey, aad: relocated })
    ).rejects.toThrow()
  })
})

describe("empty AAD", () => {
  const empty = new Uint8Array(0)
  it.each([
    ["sealing", async () => sealMessage({ key: generateStreamKey(), keyGeneration: 1, payload: "x", aad: empty })],
    [
      "wrapping",
      async () => {
        const alice = await makeRecipient()
        return wrapStreamKey({ key: generateStreamKey(), recipientPublicKey: alice.publicKey, aad: empty })
      },
    ],
    [
      "unwrapping",
      async () => {
        const alice = await makeRecipient()
        const wrap = await wrapStreamKey({
          key: generateStreamKey(),
          recipientPublicKey: alice.publicKey,
          aad: WRAP_AAD,
        })
        return unwrapStreamKey({ enc: wrap.enc, ct: wrap.ct, recipientPrivateKey: alice.privateKey, aad: empty })
      },
    ],
  ])("rejects %s with empty AAD", async (_label, run) => {
    await expect(run()).rejects.toThrow(/aad must be non-empty/)
  })
})

describe("buildWrapAad", () => {
  it("rejects ids containing the '|' delimiter", () => {
    expect(() => buildWrapAad({ streamId: "s|1", keyGeneration: 1, recipientKeyId: "uik_1" })).toThrow(
      /must not contain/
    )
    expect(() => buildWrapAad({ streamId: "s1", keyGeneration: 1, recipientKeyId: "uik|1" })).toThrow(
      /must not contain/
    )
  })
})

describe("persisted AAD layouts", () => {
  it("should build every AAD as its pinned byte layout when given fixed slot inputs", () => {
    expect({
      message: utf8Decode(buildMessageAad({ streamId: "stream_1", messageId: "msg_1", senderId: "usr_1" })),
      wrap: utf8Decode(buildWrapAad({ streamId: "stream_1", keyGeneration: 2, recipientKeyId: "uik_1" })),
      name: utf8Decode(buildNameAad({ streamId: "stream_1", keyGeneration: 2 })),
      summary: utf8Decode(buildSummaryAad({ streamId: "stream_1", keyGeneration: 2 })),
      decision: utf8Decode(
        buildDecisionAad({ streamId: "stream_1", decisionId: "decision_1", requesterBotId: "bot_1" })
      ),
      decisionNote: utf8Decode(
        buildDecisionNoteAad({ streamId: "stream_1", decisionId: "decision_1", decidedBy: "usr_1" })
      ),
      attachment: utf8Decode(ATTACHMENT_AAD),
    }).toEqual({
      message: "stream_1|msg_1|usr_1",
      wrap: "stream_1|2|uik_1",
      name: "stream_1|name|2",
      summary: "stream_1|summary|2",
      decision: "stream_1|decision|decision_1|bot_1",
      decisionNote: "stream_1|decision-note|decision_1|usr_1",
      attachment: "threa-attachment-v1",
    })
  })
})
