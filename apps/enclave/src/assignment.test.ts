import { describe, expect, it } from "vitest"
import type { EnclaveSessionAssignment } from "@threahq/types"
import { sessionAssignmentSchema } from "./assignment"

const BASE: EnclaveSessionAssignment = {
  sessionId: "session_test",
  callbackToken: "cbtok_1",
  workspaceId: "ws_test",
  streamId: "stream_x",
  wraps: [{ keyGeneration: 0, wrapEnc: "ZW5j", wrapCt: "Y3Q=" }],
  history: [],
  prompt: { ciphertext: "Y3Q=", envelope: { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" } },
  system: "You are Ariadne.",
  model: "anthropic/claude-sonnet-4.6",
  reply: { keyGeneration: 0, senderId: "persona_ariadne" },
}

// Every optional field here MUST be declared in the schema — Zod strips
// undeclared keys, and a silently dropped field is exactly how the first
// attachment slice shipped broken. These tests pin the retention.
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

describe("sessionAssignmentSchema system prompt bounds", () => {
  // Capping each half independently would double the bound the single `system`
  // field used to enforce — the split must not loosen the input limit.
  it("rejects halves that individually fit but jointly exceed the cap", () => {
    const result = sessionAssignmentSchema.safeParse({
      ...BASE,
      system: "a".repeat(80_000),
      systemVolatile: "b".repeat(80_000),
    })

    expect(result.success).toBe(false)
  })
})
