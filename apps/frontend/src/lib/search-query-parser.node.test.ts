import { describe, it, expect } from "vitest"
import { MAX_SEARCH_REFINE_CHARS, type SearchRefinement } from "@threahq/types"
import {
  parseSearchQuery,
  serializeSearchQuery,
  removeFilterFromQuery,
  boundRefines,
  serializeRefine,
  addFilterToQuery,
  getFilterLabel,
} from "./search-query-parser"

describe("parseSearchQuery", () => {
  it("should parse query with no filters", () => {
    const result = parseSearchQuery("hello world")
    expect(result.filters).toEqual([])
    expect(result.text).toBe("hello world")
  })

  it("should parse from:@ filter", () => {
    const result = parseSearchQuery("from:@martin hello")
    expect(result.filters).toHaveLength(1)
    expect(result.filters[0]).toEqual({
      type: "from",
      value: "martin",
      raw: "from:@martin",
    })
    expect(result.text).toBe("hello")
  })

  it("should parse in:# filter (channel)", () => {
    const result = parseSearchQuery("in:#general hello")
    expect(result.filters).toHaveLength(1)
    expect(result.filters[0]).toEqual({
      type: "in",
      value: "general",
      raw: "in:#general",
    })
    expect(result.text).toBe("hello")
  })

  it("should parse in:@ filter (DM)", () => {
    const result = parseSearchQuery("in:@martin hello")
    expect(result.filters).toHaveLength(1)
    expect(result.filters[0]).toEqual({
      type: "in",
      value: "martin",
      raw: "in:@martin",
    })
    expect(result.text).toBe("hello")
  })

  it("should parse status: filter", () => {
    const result = parseSearchQuery("status:active hello")
    expect(result.filters).toHaveLength(1)
    expect(result.filters[0]).toEqual({
      type: "status",
      value: "active",
      raw: "status:active",
    })
    expect(result.text).toBe("hello")
  })

  it("should parse is: filter as type filter", () => {
    const result = parseSearchQuery("is:scratchpad hello")
    expect(result.filters).toHaveLength(1)
    expect(result.filters[0]).toEqual({
      type: "type",
      value: "scratchpad",
      raw: "is:scratchpad",
    })
    expect(result.text).toBe("hello")
  })

  it("should parse after: filter", () => {
    const result = parseSearchQuery("after:2025-01-01 hello")
    expect(result.filters).toHaveLength(1)
    expect(result.filters[0]).toEqual({
      type: "after",
      value: "2025-01-01",
      raw: "after:2025-01-01",
    })
    expect(result.text).toBe("hello")
  })

  it("should parse multiple filters", () => {
    const result = parseSearchQuery("from:@martin in:#general is:channel hello world")
    expect(result.filters).toHaveLength(3)
    expect(result.filters[0].type).toBe("from")
    expect(result.filters[1].type).toBe("in")
    expect(result.filters[2].type).toBe("type")
    expect(result.text).toBe("hello world")
  })

  it("separates quoted phrases from semantic text while preserving text", () => {
    expect(parseSearchQuery('created pr "1429"')).toMatchObject({
      text: 'created pr "1429"',
      semanticText: "created pr",
      phrases: ["1429"],
      filters: [],
    })
  })

  it("recognizes smart punctuation quotes", () => {
    expect(parseSearchQuery("created pr “1429”")).toMatchObject({
      text: "created pr “1429”",
      semanticText: "created pr",
      phrases: ["1429"],
    })
  })

  it("keeps filters inside quoted phrases literal", () => {
    expect(parseSearchQuery('"from:@martin" from:@sara')).toMatchObject({
      text: '"from:@martin"',
      semanticText: "",
      phrases: ["from:@martin"],
      filters: [{ type: "from", value: "sara", raw: "from:@sara" }],
    })
  })

  it("keeps unbalanced quotes in semantic text", () => {
    expect(parseSearchQuery('created "pr 1429')).toMatchObject({
      text: 'created "pr 1429',
      semanticText: 'created "pr 1429',
      phrases: [],
    })
  })
})

describe("boundRefines", () => {
  it("keeps only the newest refines the backend accepts", () => {
    expect(boundRefines([" one ", "", "   ", "x".repeat(MAX_SEARCH_REFINE_CHARS + 1), "two"])).toEqual(["one", "two"])
    expect(boundRefines(["a", "b", "c", "d", "e", "f", "g"])).toEqual(["c", "d", "e", "f", "g"])
    expect(boundRefines(["x".repeat(MAX_SEARCH_REFINE_CHARS)])).toEqual(["x".repeat(MAX_SEARCH_REFINE_CHARS)])
  })

  it("reads a row refinement out of its URL form; anything but a bare conversation id stays prose", () => {
    expect(
      boundRefines([
        "more:conv_1",
        "drop:conv_2",
        "more:",
        "drop: anything from Bob",
        "more:conv_1 please",
        { kind: "drop", conversationId: "" },
      ])
    ).toEqual([
      { kind: "more", conversationId: "conv_1" },
      { kind: "drop", conversationId: "conv_2" },
      "more:",
      "drop: anything from Bob",
      "more:conv_1 please",
    ])
  })
})

describe("serializeRefine", () => {
  it("round-trips both shapes through the URL form", () => {
    const refines: SearchRefinement[] = ["only decisions", { kind: "more", conversationId: "conv_1" }]
    expect(refines.map(serializeRefine)).toEqual(["only decisions", "more:conv_1"])
    expect(boundRefines(refines.map(serializeRefine))).toEqual(refines)
  })
})

describe("serializeSearchQuery", () => {
  it("should build query from filters and text", () => {
    const filters = [
      { type: "from" as const, value: "martin", raw: "from:@martin" },
      { type: "in" as const, value: "general", raw: "in:#general" },
    ]
    const result = serializeSearchQuery(filters, "hello world")
    expect(result).toBe("from:@martin in:#general hello world")
  })
})

describe("removeFilterFromQuery", () => {
  it("should remove filter by index", () => {
    const query = "from:@martin in:#general hello"
    const result = removeFilterFromQuery(query, 0)
    expect(result).toBe("in:#general hello")
  })
})

describe("addFilterToQuery", () => {
  it("should add from filter", () => {
    const result = addFilterToQuery("hello", "from", "martin")
    expect(result).toBe("from:@martin hello")
  })

  it("should add in filter for channel (with #)", () => {
    const result = addFilterToQuery("hello", "in", "#general")
    expect(result).toBe("in:#general hello")
  })

  it("should add in filter for DM (without #)", () => {
    const result = addFilterToQuery("hello", "in", "martin")
    expect(result).toBe("in:@martin hello")
  })
})

describe("getFilterLabel", () => {
  it("should return label for from filter", () => {
    const result = getFilterLabel({ type: "from", value: "martin", raw: "from:@martin" })
    expect(result).toBe("@martin")
  })
})
