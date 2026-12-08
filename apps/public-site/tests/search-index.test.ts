import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import type { SearchEntry } from "../src/lib/search"

const dist = fileURLToPath(new URL("../dist", import.meta.url))
const index: SearchEntry[] = JSON.parse(readFileSync(join(dist, "developers/search-index.json"), "utf8"))

describe("docs search index", () => {
  test("covers pages, headings, operations and fields", () => {
    expect(new Set(index.map((e) => e.kind))).toEqual(new Set(["page", "heading", "operation", "field"]))
  })

  test("links every hit to an anchor the page renders", () => {
    const html = new Map<string, string>()
    for (const e of index) {
      const [route, hash] = e.url.split("#")
      const file = join(dist, route, "index.html")
      if (!html.has(file)) html.set(file, readFileSync(file, "utf8"))
      if (hash)
        expect({ url: e.url, found: html.get(file)!.includes(`id="${hash}"`) }).toEqual({ url: e.url, found: true })
    }
  })
})
