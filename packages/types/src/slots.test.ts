import { describe, expect, test } from "bun:test"

import { parseSharedMessageSlotKey, sharedMessageSlotKey, type SharedMessageRef } from "./slots"

describe("sharedMessageSlotKey", () => {
  test("pins that differ in revision or span get distinct keys", () => {
    const keys = new Set([
      sharedMessageSlotKey("msg_1"),
      sharedMessageSlotKey("msg_1", 1),
      sharedMessageSlotKey("msg_1", 2),
      sharedMessageSlotKey("msg_1", 2, { from: 0, to: 4 }),
      sharedMessageSlotKey("msg_1", 2, { from: 0, to: 5 }),
    ])
    expect(keys.size).toBe(5)
  })
})

describe("parseSharedMessageSlotKey", () => {
  const refs: SharedMessageRef[] = [
    { messageId: "msg_1", version: null, range: null },
    { messageId: "msg_1", version: 3, range: null },
    { messageId: "msg_1", version: 3, range: { from: 4, to: 19 } },
  ]

  test("round-trips every key shape the builder emits", () => {
    for (const ref of refs) {
      expect(parseSharedMessageSlotKey(sharedMessageSlotKey(ref.messageId, ref.version, ref.range))).toEqual(ref)
    }
  })
})
