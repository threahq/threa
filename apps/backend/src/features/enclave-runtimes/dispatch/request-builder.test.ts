import { describe, expect, it } from "bun:test"
import { ENCLAVE_ASSIGNMENT_MAX_COMPLETION_TOKENS } from "@threahq/types"
import type { Message } from "../../messaging"
import type { E2eStream, E2eStreamActor, StreamE2eKeyWrap } from "../../e2e-streams"
import { buildEnclaveSessionAssignment, type BuildInvokeInputs } from "./request-builder"

const E2E: E2eStream = {
  streamId: "stream_1",
  workspaceId: "ws_1",
  enabledAt: new Date(),
  ownerUserId: "usr_owner",
  ownerUserKeyId: "e2ek_owner",
  currentKeyGeneration: 1,
  hasSealedName: false,
}

const ENCLAVE_ACTOR: E2eStreamActor = { kind: "enclave", actorId: "enclave", keyId: null }

function wrap(keyId: string, gen: number): StreamE2eKeyWrap {
  return {
    keyGeneration: gen,
    recipientKeyId: keyId,
    recipientKind: "enclave",
    wrapEnc: `enc_${keyId}_${gen}`,
    wrapCt: `ct_${keyId}_${gen}`,
  }
}

let seq = 0n
function msg(id: string, authorType: "user" | "persona", text: string, gen = 1): Message {
  return {
    id,
    authorType,
    authorId: authorType === "persona" ? "persona_ariadne" : "usr_kris",
    sequence: ++seq,
    createdAt: new Date("2026-06-02T09:27:00.000Z"),
    ciphertext: Buffer.from(`cipher:${text}`),
    envelope: { v: 2, keyGeneration: gen, iv: "aXY=", aad: "YWFk" },
  } as unknown as Message
}

const PERSONA = {
  systemPrompt: "You are Ariadne.",
  systemVolatilePrompt: "",
  model: "anthropic/claude-sonnet-4.6",
  fallbackModels: ["anthropic/claude-haiku-5.5"],
  temperature: 0.7,
  maxTokens: null,
}

function inputs(over: Partial<BuildInvokeInputs> = {}): BuildInvokeInputs {
  return {
    e2e: E2E,
    actors: [ENCLAVE_ACTOR],
    eikKeyId: "eik_live",
    wraps: [wrap("eik_live", 1)],
    trigger: msg("msg_trigger", "user", "hello"),
    triggerStreamId: "thread_1",
    authorNames: new Map([["usr_kris", "Kris"]]),
    priorMessages: [],
    threadOpening: null,
    persona: PERSONA,
    replySenderId: "persona_ariadne",
    sessionId: "session_test",
    callbackToken: "cbtok_test",
    allowedToolCategories: null,
    ...over,
  }
}

describe("buildEnclaveSessionAssignment", () => {
  it("builds the assignment for the claiming EIK, sending the persona model id", () => {
    const assignment = buildEnclaveSessionAssignment(inputs())
    expect(assignment).toMatchObject({
      sessionId: "session_test",
      callbackToken: "cbtok_test",
      workspaceId: "ws_1",
      triggerStreamId: "thread_1",
      model: "anthropic/claude-sonnet-4.6",
      fallbackModels: ["anthropic/claude-haiku-5.5"],
      system: "You are Ariadne.",
      temperature: 0.7,
      reply: { keyGeneration: 1, senderId: "persona_ariadne" },
      prompt: { ciphertext: Buffer.from("cipher:hello").toString("base64") },
      wraps: [{ keyGeneration: 1, wrapEnc: "enc_eik_live_1", wrapCt: "ct_eik_live_1" }],
      trigger: { messageId: "msg_trigger", authorName: "Kris", authorType: "user" },
    })
    expect(assignment).not.toHaveProperty("maxTokens")
  })

  it("should cap max tokens at the enclave's limit when a workspace override asks for more", () => {
    const assignment = buildEnclaveSessionAssignment(inputs({ persona: { ...PERSONA, maxTokens: 100_000 } }))
    expect(assignment?.maxTokens).toBe(ENCLAVE_ASSIGNMENT_MAX_COMPLETION_TOKENS)
  })

  it("should carry each message's id, author and time when building history", () => {
    const own = msg("msg_own", "persona", "on it")
    const fromUser = { ...msg("msg_user", "user", "thanks"), clientMessageId: "client_user" }

    const assignment = buildEnclaveSessionAssignment(inputs({ priorMessages: [own, fromUser] }))

    expect(
      assignment?.history.map(({ messageId, clientMessageId, authorId, authorType, authorName, createdAt }) => ({
        messageId,
        clientMessageId,
        authorId,
        authorType,
        authorName,
        createdAt,
      }))
    ).toEqual([
      {
        messageId: "msg_own",
        clientMessageId: undefined,
        authorId: "persona_ariadne",
        authorType: "persona",
        authorName: "Unknown",
        createdAt: "2026-06-02T09:27:00.000Z",
      },
      {
        messageId: "msg_user",
        clientMessageId: "client_user",
        authorId: "usr_kris",
        authorType: "user",
        authorName: "Kris",
        createdAt: "2026-06-02T09:27:00.000Z",
      },
    ])
  })

  it("ships opaque revision-fenced naming without plaintext title metadata", () => {
    const naming = {
      stateRevision: 4,
      titleRevision: 2,
      checkpoint: 3 as const,
      messageCount: 3,
      forced: true,
      reason: "ordinary" as const,
      currentSealedTitle: {
        ciphertext: "Y3Q=",
        envelope: { v: 2, keyGeneration: 1, iv: "aXY=", aad: "YWFk" },
      },
    }
    const assignment = buildEnclaveSessionAssignment(inputs({ naming }))
    expect(assignment).toMatchObject({ naming })
    expect(JSON.stringify(assignment)).not.toContain("currentTitle")
  })

  it("returns null when no enclave actor is invited", () => {
    expect(
      buildEnclaveSessionAssignment(inputs({ actors: [{ kind: "bot", actorId: "bot_x", keyId: null }] }))
    ).toBeNull()
  })

  it("returns null when the claiming EIK has no wrap for the current generation", () => {
    expect(buildEnclaveSessionAssignment(inputs({ wraps: [wrap("eik_live", 0)] }))).toBeNull()
  })

  it("ships only the claiming EIK's wraps, never another instance's", () => {
    const assignment = buildEnclaveSessionAssignment(inputs({ wraps: [wrap("eik_other", 1), wrap("eik_live", 1)] }))
    expect(assignment!.wraps.every((w) => w.wrapEnc.includes("eik_live"))).toBe(true)
  })

  it("requires the claiming EIK to open the trigger generation too (rotated-key case)", () => {
    const trigger = msg("msg_trigger", "user", "hello", 0)

    expect(buildEnclaveSessionAssignment(inputs({ trigger, wraps: [wrap("eik_live", 1)] }))).toBeNull()

    const assignment = buildEnclaveSessionAssignment(
      inputs({ trigger, wraps: [wrap("eik_live", 0), wrap("eik_live", 1)] })
    )
    expect(assignment).not.toBeNull()
    expect(assignment!.wraps.map((w) => w.keyGeneration).sort()).toEqual([0, 1])
    expect(assignment!.reply.keyGeneration).toBe(1)
  })

  it("should drop non-E2E rows when building history", () => {
    const plaintext = { id: "msg_plain", authorType: "user", ciphertext: null, envelope: null } as unknown as Message
    const assignment = buildEnclaveSessionAssignment(
      inputs({
        priorMessages: [msg("msg_a", "user", "q"), msg("msg_b", "persona", "a"), plaintext],
      })
    )
    expect(assignment!.history.map((h) => h.messageId)).toEqual(["msg_a", "msg_b"])
  })

  it("carries the stream's tool-privacy policy onto the assignment", () => {
    const assignment = buildEnclaveSessionAssignment(inputs({ allowedToolCategories: ["web"] }))
    expect(assignment!.allowedToolCategories).toEqual(["web"])
  })

  it("should carry prior transcripts and omit the field when there are none", () => {
    const prior = {
      ciphertext: "Y3Q=",
      envelope: { v: 2, keyGeneration: 1, iv: "aXY=", aad: "YWFk" },
      sessionId: "session_prior",
    }

    expect(buildEnclaveSessionAssignment(inputs({ priorTranscripts: [prior] }))?.priorTranscripts).toEqual([prior])
    expect(buildEnclaveSessionAssignment(inputs({ priorTranscripts: [] }))).not.toHaveProperty("priorTranscripts")
  })
})
