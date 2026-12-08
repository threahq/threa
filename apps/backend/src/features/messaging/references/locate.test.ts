import { describe, expect, it } from "bun:test"
import type { JSONContent } from "@threahq/types"
import { locateSnippetRange } from "./locate"

describe("locateSnippetRange", () => {
  it("should pin a whole-message quote when the source text holds a raw emoji", () => {
    const source: JSONContent = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "hah, ibland alltså 😆" }] }],
    }

    expect(locateSnippetRange(source, "hah, ibland alltså :laughing:")).toEqual({ range: null })
  })
})
