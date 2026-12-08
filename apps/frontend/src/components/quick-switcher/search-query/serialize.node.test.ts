import { describe, it, expect } from "vitest"
import { serialize } from "./serialize"
import { parse } from "./parse"
import type { QueryNode } from "./types"

describe("serialize", () => {
  it("should serialize a filter node to filterType:value", () => {
    const nodes: QueryNode[] = [{ type: "filter", filterType: "from", value: "@martin" }]
    expect(serialize(nodes)).toBe("from:@martin")
  })

  it("should serialize multiple filter nodes", () => {
    const nodes: QueryNode[] = [
      { type: "filter", filterType: "from", value: "@martin" },
      { type: "filter", filterType: "in", value: "#general" },
    ]
    expect(serialize(nodes)).toBe("from:@martin in:#general")
  })

  it("should preserve quoted strings as literal text", () => {
    const nodes: QueryNode[] = [{ type: "text", text: "from:@martin", isQuoted: true }]
    expect(serialize(nodes)).toBe('"from:@martin"')
  })
})

describe("parse", () => {
  it("should parse from:@slug into filter node", () => {
    const result = parse("from:@martin")
    expect(result).toEqual([{ type: "filter", filterType: "from", value: "@martin" }])
  })

  it("should parse in:@user into filter node (DM)", () => {
    const result = parse("in:@martin")
    expect(result).toEqual([{ type: "filter", filterType: "in", value: "@martin" }])
  })

  it("should parse is:scratchpad into type filter node", () => {
    const result = parse("is:scratchpad")
    expect(result).toEqual([{ type: "filter", filterType: "type", value: "scratchpad" }])
  })

  it("should parse @slug as text node (NOT filter)", () => {
    const result = parse("@martin")
    expect(result).toEqual([{ type: "text", text: "@martin" }])
  })

  it("should parse quoted string as literal text", () => {
    const result = parse('"from:@martin"')
    expect(result).toEqual([{ type: "text", text: "from:@martin", isQuoted: true }])
  })

  it("should handle mixed filters and text", () => {
    const result = parse("from:@martin restaurants in:#general")
    expect(result).toEqual([
      { type: "filter", filterType: "from", value: "@martin" },
      { type: "text", text: "restaurants" },
      { type: "filter", filterType: "in", value: "#general" },
    ])
  })

  it("should normalize ? prefix (remove it)", () => {
    const result = parse("? from:@martin")
    expect(result).toEqual([{ type: "filter", filterType: "from", value: "@martin" }])
  })
})

describe("roundtrip (parse -> serialize -> parse)", () => {
  const testCases = [
    "from:@martin",
    "from:@martin in:#general",
    "from:@martin restaurants status:active",
    "restaurants",
    "@martin",
    "#general",
    "from:@martin with:@kate in:#general type:channel status:active after:2025-01-01 before:2025-12-31 restaurants",
  ]

  for (const input of testCases) {
    it(`should roundtrip: "${input}"`, () => {
      const parsed = parse(input)
      const serialized = serialize(parsed)
      const reparsed = parse(serialized)
      expect(reparsed).toEqual(parsed)
    })
  }
})
