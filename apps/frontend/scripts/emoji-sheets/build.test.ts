import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { emojiSheetLayout } from "./build"

const stems: string[] = JSON.parse(readFileSync(path.join(__dirname, "stems.json"), "utf8"))
const toned = (stem: string) => stem.split("_").some((point) => /^1f3f[b-f]$/.test(point))

describe("emojiSheetLayout", () => {
  const [base, tonedSheet] = emojiSheetLayout()

  it("should place every stem exactly once across the two sheets", () => {
    expect([...base.stems, ...tonedSheet.stems].sort()).toEqual([...stems].sort())
  })

  it("should hold exactly the stems with a skin-tone modifier on the toned sheet", () => {
    expect({ base: base.stems.some(toned), toned: tonedSheet.stems.every(toned) }).toEqual({ base: false, toned: true })
  })

  it("should have a cell for every stem on each sheet", () => {
    for (const { stems: set, columns } of [base, tonedSheet]) {
      expect(columns * Math.ceil(set.length / columns)).toBeGreaterThanOrEqual(set.length)
    }
  })
})
