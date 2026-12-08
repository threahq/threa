import { describe, test, expect } from "bun:test"
import { fingerprintContent, fingerprintManifest } from "./fingerprint"

describe("fingerprintContent", () => {
  test("produces a deterministic sha256 for the same input", () => {
    const a = fingerprintContent("hello world")
    const b = fingerprintContent("hello world")
    expect(a).toBe(b)
    expect(a).toMatch(/^sha256:[0-9a-f]{64}$/)
  })
})

describe("fingerprintManifest", () => {
  test("flips when a message's content fingerprint changes", () => {
    const before = fingerprintManifest([
      { messageId: "msg_a", contentFingerprint: "sha256:a1", editedAt: null, deleted: false },
    ])
    const after = fingerprintManifest([
      { messageId: "msg_a", contentFingerprint: "sha256:a2", editedAt: null, deleted: false },
    ])
    expect(before).not.toBe(after)
  })

  test("flips when editedAt changes even if content fingerprint is the same", () => {
    const before = fingerprintManifest([
      { messageId: "msg_a", contentFingerprint: "sha256:a1", editedAt: null, deleted: false },
    ])
    const after = fingerprintManifest([
      { messageId: "msg_a", contentFingerprint: "sha256:a1", editedAt: "2026-04-22T09:10:00Z", deleted: false },
    ])
    expect(before).not.toBe(after)
  })
})
