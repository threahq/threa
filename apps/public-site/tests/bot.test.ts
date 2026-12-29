import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { THREA_BOT_CONTACT_URL } from "@threahq/types"

describe("bot contact page", () => {
  test("should ship a page at the contact URL Threa sends in its user agent", () => {
    const { pathname } = new URL(THREA_BOT_CONTACT_URL)
    expect(existsSync(fileURLToPath(new URL(`../dist${pathname}/index.html`, import.meta.url)))).toBe(true)
  })
})
