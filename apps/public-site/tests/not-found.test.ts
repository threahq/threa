import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"

const dist = (p: string) => fileURLToPath(new URL(`../dist${p}`, import.meta.url))

describe("404 page", () => {
  test("should ship a built 404.html fallback", () => {
    expect(existsSync(dist("/404.html"))).toBe(true)
  })
})
