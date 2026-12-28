import { describe, expect, it } from "vitest"
import {
  ENCLAVE_ASSIGNMENT_MAX_PRIOR_TRANSCRIPTS,
  ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES,
  type EnclaveSessionAssignment,
} from "@threahq/types"
import { sessionAssignmentSchema } from "./assignment"

const BASE: EnclaveSessionAssignment = {
  sessionId: "session_test",
  callbackToken: "cbtok_1",
  workspaceId: "ws_test",
  streamId: "stream_x",
  wraps: [{ keyGeneration: 0, wrapEnc: "ZW5j", wrapCt: "Y3Q=" }],
  history: [],
  prompt: {
    ciphertext: "Y3Q=",
    envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
    messageId: "msg_user",
    authorId: "usr_owner",
    authorType: "user",
    authorName: "Owner",
    createdAt: "2026-06-13T09:00:00.000Z",
  },
  system: "You are Ariadne.",
  model: "anthropic/claude-sonnet-4.6",
  reply: { keyGeneration: 0, senderId: "persona_ariadne" },
}

describe("sessionAssignmentSchema", () => {
  it("keeps callbackToken through parsing (a stripped token would break every session callback)", () => {
    const parsed = sessionAssignmentSchema.parse(BASE)
    expect(parsed.callbackToken).toBe("cbtok_1")
  })

  it("rejects an assignment without a callbackToken — a tokenless turn could never report a result", () => {
    const { callbackToken: _token, ...rest } = BASE
    expect(sessionAssignmentSchema.safeParse(rest).success).toBe(false)
  })

  it("keeps attachmentCiphertexts through parsing (the attachment-slice regression)", () => {
    const parsed = sessionAssignmentSchema.parse({
      ...BASE,
      attachmentCiphertexts: [{ attachmentId: "attach_1", ciphertext: "b64bytes" }],
    })
    expect(parsed.attachmentCiphertexts).toEqual([{ attachmentId: "attach_1", ciphertext: "b64bytes" }])
  })
})

describe("sessionAssignmentSchema field retention", () => {
  const sealed = { ciphertext: "Y3Q=", envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" } }
  const meta = {
    messageId: "msg_user",
    authorId: "usr_owner",
    authorType: "user" as const,
    authorName: "Owner",
    createdAt: "2026-06-13T09:00:00.000Z",
  }
  const FULL: Required<EnclaveSessionAssignment> = {
    ...BASE,
    triggerStreamId: "thread_x",
    history: [{ ...sealed, ...meta, clientMessageId: "client_1", sequence: "41" }],
    threadOpening: { ...sealed, ...meta },
    temporal: { timezone: "Europe/Stockholm", dateFormat: "YYYY-MM-DD", timeFormat: "24h" },
    systemVolatile: "Today is Tuesday.",
    fallbackModels: ["anthropic/claude-haiku-5.5"],
    temperature: 0.3,
    maxTokens: 1024,
    trigger: { messageId: "msg_1", authorName: "Ada", authorType: "user", createdAt: "2026-01-01T00:00:00.000Z" },
    allowedToolCategories: ["messaging"],
    attachmentCiphertexts: [{ attachmentId: "attach_1", ciphertext: "b64bytes" }],
    naming: {
      stateRevision: 1,
      titleRevision: 0,
      checkpoint: 1,
      messageCount: 1,
      forced: false,
      reason: "ordinary",
    },
    recentDigests: [{ ...sealed, completedAt: "2026-01-01T00:00:00.000Z" }],
    maxChars: 80_000,
    priorSummary: sealed,
    summaryCursor: "40",
    priorTranscripts: [{ ...sealed, sessionId: "session_prior" }],
    deletedMessageIds: ["msg_deleted"],
  }

  it("should keep every declared assignment field when the backend ships all of them", () => {
    expect(sessionAssignmentSchema.parse(FULL)).toEqual(FULL)
  })
})

describe("sessionAssignmentSchema fallback models", () => {
  it("should default to no fallback models when an older backend omits them", () => {
    expect(sessionAssignmentSchema.parse(BASE).fallbackModels).toEqual([])
  })
})

describe("sessionAssignmentSchema system prompt bounds", () => {
  it("rejects halves that individually fit but jointly exceed the cap", () => {
    const result = sessionAssignmentSchema.safeParse({
      ...BASE,
      system: "a".repeat(80_000),
      systemVolatile: "b".repeat(80_000),
    })

    expect(result.success).toBe(false)
  })
})

describe("sessionAssignmentSchema prior transcripts", () => {
  const prior = (ciphertext: string) => ({
    ciphertext,
    envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" },
    sessionId: "session_prior",
  })

  it("should reject prior transcripts that together exceed the replay budget", () => {
    const half = "A".repeat(Math.ceil(ENCLAVE_TRANSCRIPT_REPLAY_BUDGET_BYTES / 3) * 2 + 4)
    expect(sessionAssignmentSchema.safeParse({ ...BASE, priorTranscripts: [prior(half), prior(half)] }).success).toBe(
      false
    )
  })

  it("should reject more prior transcripts than the assignment allows", () => {
    const many = Array.from({ length: ENCLAVE_ASSIGNMENT_MAX_PRIOR_TRANSCRIPTS + 1 }, () => prior("Y3Q="))
    expect(sessionAssignmentSchema.safeParse({ ...BASE, priorTranscripts: many }).success).toBe(false)
  })
})
