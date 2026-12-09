import { describe, expect, test } from "bun:test"
import { advisoryLockKey, advisoryXactLockKeys } from "./advisory-lock"
import type { Querier } from "./index"

function recordingQuerier() {
  const calls: { text: string; values: unknown[] }[] = []
  const db = {
    query: async (text: string, values: unknown[]) => {
      calls.push({ text, values })
      return { rows: [], rowCount: 0 }
    },
  } as unknown as Querier
  return { db, calls }
}

describe("advisory locks", () => {
  test("derives one namespaced key", () => {
    expect<string>(advisoryLockKey("e2e_key_roll", "ws_1", "stream_1")).toBe("e2e_key_roll:ws_1:stream_1")
  })

  test("refuses a key without a namespace or parts", () => {
    expect(() => advisoryLockKey("", "ws_1")).toThrow("needs a namespace and at least one part")
    expect(() => advisoryLockKey("custom_emojis")).toThrow("needs a namespace and at least one part")
  })

  test("takes each distinct key once, in sorted order", async () => {
    const { db, calls } = recordingQuerier()
    const b = advisoryLockKey("source", "ws_1", "msg_b")
    const a = advisoryLockKey("source", "ws_1", "msg_a")

    await advisoryXactLockKeys(db, [b, a, b])

    expect(calls).toEqual([
      { text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", values: ["source:ws_1:msg_a"] },
      { text: "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", values: ["source:ws_1:msg_b"] },
    ])
  })
})
