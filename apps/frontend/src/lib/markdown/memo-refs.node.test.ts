import { describe, expect, it } from "vitest"
import { extractMemoRefs } from "./memo-refs"

describe("extractMemoRefs", () => {
  it("extracts a memo ref with its title", () => {
    expect(extractMemoRefs("See [Auth rewrite](memo:memo_01ABC) for details")).toEqual([
      { memoId: "memo_01ABC", title: "Auth rewrite" },
    ])
  })

  it("unescapes brackets and backslashes in the title", () => {
    expect(extractMemoRefs("[Auth [v2\\]\\\\rewrite](memo:memo_01ABC)")).toEqual([
      { memoId: "memo_01ABC", title: "Auth [v2]\\rewrite" },
    ])
  })
})
