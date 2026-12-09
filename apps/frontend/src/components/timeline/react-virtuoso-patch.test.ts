import { describe, it, expect } from "vitest"
import { resolve, dirname } from "node:path"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"

const require = createRequire(import.meta.url)
const distDir = dirname(require.resolve("react-virtuoso"))
const mjs = readFileSync(resolve(distDir, "index.mjs"), "utf8")
const cjs = readFileSync(resolve(distDir, "index.cjs"), "utf8")

describe("react-virtuoso patch is applied", () => {
  it("keeps the PR #521 synchronous deviation write", () => {
    expect(mjs).toContain("lR_threa")
    expect(cjs).toContain("lR_threa")
  })

  it("makes the binary search total in the ESM bundle (index.mjs)", () => {
    expect(mjs).toContain("if (i === void 0)")
    expect(mjs).toContain("return Math.max(0, s - 1)")
    expect(mjs).toContain("return Math.max(0, Math.min(t.length - 1, r))")
    expect(mjs).not.toContain("const s = Math.floor((o + r) / 2), i = t[s], l = n(i, e);")
  })

  it("makes the scrollToIndex location normalizer total in the ESM bundle (index.mjs)", () => {
    expect(mjs).toContain("if (t == null) return 0;")
    expect(mjs).toMatch(
      /const n = e - 1;\s*\/\* threa patch[\s\S]*?\*\/\s*if \(t == null\) return 0;\s*return typeof t == "number"/
    )
  })
})
