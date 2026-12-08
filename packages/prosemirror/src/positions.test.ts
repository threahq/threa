import { describe, expect, it } from "bun:test"
import type { JSONContent } from "@threahq/types"

import { LEAF_NODE_TYPES, nodeSize, UnknownNodeTypeError } from "./positions"

const fixture: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Hello " },
        { type: "text", text: "world", marks: [{ type: "bold" }] },
      ],
    },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "a" },
        { type: "mention", attrs: { id: "usr_1", slug: "alice", mentionType: "user" } },
        { type: "text", text: "b" },
      ],
    },
  ],
}

describe("nodeSize", () => {
  it("sizes every non-text leaf node as 1", () => {
    for (const type of LEAF_NODE_TYPES) {
      if (type === "text") continue
      expect([type, nodeSize({ type })]).toEqual([type, 1])
    }
  })

  it("sizes a container as 2 + its children", () => {
    expect(nodeSize(fixture.content![0])).toBe(13)
    expect(nodeSize(fixture.content![1])).toBe(5)
    expect(
      nodeSize({
        type: "bulletList",
        content: [{ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }] }],
      })
    ).toBe(8)
  })

  it("throws on an unrecognised childless node instead of guessing its size", () => {
    expect(() => nodeSize({ type: "future" })).toThrow(UnknownNodeTypeError)
  })
})
