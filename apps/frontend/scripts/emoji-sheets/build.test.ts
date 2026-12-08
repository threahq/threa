import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { emojiSheetLayout } from "./build"

const stems: string[] = JSON.parse(readFileSync(path.join(__dirname, "stems.json"), "utf8"))

describe("emojiSheetLayout", () => {
  const [base, tonedSheet] = emojiSheetLayout()

  it("should place every stem exactly once across the two sheets", () => {
    expect([...base.stems, ...tonedSheet.stems].sort()).toEqual([...stems].sort())
  })
})
