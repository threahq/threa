import { describe, it, expect } from "vitest"
import { resolveFrontierEventId, resolveFrontierSequence } from "./read-frontier"

describe("resolveFrontierEventId", () => {
  it("a present row with a watermark resolves to it", () => {
    expect(resolveFrontierEventId({ lastReadEventId: "evt_rs" })).toBe("evt_rs")
  })

  it("stays undefined (hydrating) while the row is absent", () => {
    expect(resolveFrontierEventId(undefined)).toBeUndefined()
  })
})

describe("resolveFrontierSequence", () => {
  it("a present never-read row resolves to null", () => {
    expect(resolveFrontierSequence({ lastReadEventId: null, lastReadSequence: null })).toBeNull()
  })

  it("a watermark with no sequence is unresolvable, never guessed as never-read", () => {
    expect(resolveFrontierSequence({ lastReadEventId: "evt_rs", lastReadSequence: null })).toBeUndefined()
  })
})
