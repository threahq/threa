import { describe, it, expect } from "vitest"

function findFromFilterMatch(textBefore: string) {
  const matchWithAt = textBefore.match(/(?:^|\s)(from:@)(\S*)$/)
  return matchWithAt
}

function findFromFilterMatchExpected(textBefore: string) {
  const match = textBefore.match(/(?:^|\s)(from:@?)(\S*)$/)
  return match
}

describe("from: filter trigger - current behavior (with @)", () => {
  it("should match from:@martin", () => {
    const match = findFromFilterMatch("from:@martin")
    expect(match).not.toBeNull()
    expect(match?.[2]).toBe("martin")
  })

  it("should NOT match from: without @", () => {
    const match = findFromFilterMatch("from:")
    expect(match).toBeNull()
  })
})

describe("from: filter trigger - expected behavior (with or without @)", () => {
  it("should ALSO match from: without @ to trigger suggestions", () => {
    const match = findFromFilterMatchExpected("from:")
    expect(match).not.toBeNull()
    expect(match?.[2]).toBe("")
  })
})
