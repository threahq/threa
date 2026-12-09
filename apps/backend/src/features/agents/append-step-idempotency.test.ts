import { describe, expect, it } from "bun:test"
import { AgentSessionRepository } from "./session-repository"
import type { Querier } from "../../db"

interface FakeStepRow {
  id: string
  session_id: string
  step_number: number
  step_type: string
  content: unknown
  content_ciphertext: unknown
  content_envelope: unknown
  sources: unknown
  message_id: unknown
  tokens_used: unknown
  started_at: Date
  completed_at: Date | null
}

function stepRow(overrides: Partial<FakeStepRow>): FakeStepRow {
  return {
    id: "step_x",
    session_id: "sess_1",
    step_number: 1,
    step_type: "thinking",
    content: null,
    content_ciphertext: null,
    content_envelope: null,
    sources: null,
    message_id: null,
    tokens_used: null,
    started_at: new Date("2026-06-23T00:00:00Z"),
    completed_at: null,
    ...overrides,
  }
}

function makeDb(responses: Array<{ rowCount?: number; rows: unknown[] }>): Querier {
  let i = 0
  return {
    query: async () => {
      const next = responses[i++]
      return next as never
    },
  } as unknown as Querier
}

const baseParams = { id: "step_new", sessionId: "sess_1", stepType: "thinking" as const, startedAt: new Date() }

describe("AgentSessionRepository.appendStep — client_step_id idempotency", () => {
  it("dedups a re-send under the same client_step_id to the row the first append created", async () => {
    const existing = stepRow({ id: "step_orig", step_number: 5 })
    const db = makeDb([{ rowCount: 1, rows: [{}] }, { rows: [] }, { rows: [existing] }])

    const result = await AgentSessionRepository.appendStep(db, "ws_1", { ...baseParams, clientStepId: "key-1" })

    expect({ id: result.id, stepNumber: result.stepNumber }).toEqual({ id: "step_orig", stepNumber: 5 })
  })

  it("throws on a colliding step id when no client_step_id was supplied (no dedup escape hatch)", async () => {
    const db = makeDb([{ rowCount: 1, rows: [{}] }, { rows: [] }, { rowCount: 1, rows: [{}] }])

    await expect(AgentSessionRepository.appendStep(db, "ws_1", baseParams)).rejects.toThrow("already exists")
  })
})
