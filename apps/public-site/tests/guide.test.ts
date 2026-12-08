import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadGuideArticles } from "@threahq/user-guide"

import { MIRROR_PREFIX, mirrorCandidates } from "../functions/_middleware"
import type { SearchEntry } from "../src/lib/search"
import { rehypeAppLinks } from "../src/lib/rehype-app-links"

const dist = fileURLToPath(new URL("../dist", import.meta.url))
const read = (path: string) => readFileSync(join(dist, path), "utf8")
const articles = loadGuideArticles()
const index: SearchEntry[] = JSON.parse(read("guide/search-index.json"))

describe("user guide pages", () => {
  test("builds a page and a markdown mirror for the overview and every article", () => {
    for (const path of ["guide", ...articles.map((a) => `guide/${a.slug}`)]) {
      const mirror = path === "guide" ? "guide/index.md" : `${path}.md`
      expect(read(`${path}/index.html`)).toContain('<article class="docs-article is-guide">')
      expect(read(mirror).startsWith(MIRROR_PREFIX)).toBe(true)
      expect(mirrorCandidates(`/${path}`)).toContain(`/${mirror}`)
    }
  })

  test("renders app: links as chips into the app and leaves no raw app: href behind", () => {
    const html = read("guide/meet-ariadne/index.html")
    expect(html).toMatch(/<a href="https:\/\/[^"]+" class="app-link" title="Opens your Threa workspace">Your AI<\/a>/)
    expect(html).not.toContain('href="app:')
  })

  test("lists the guide in llms.txt, carries it in llms-full.txt and routes /guide through the markdown middleware", () => {
    const llms = read("llms.txt")
    expect(llms).toContain("## User guide (rough draft)")
    for (const a of articles) expect(llms).toContain(`(https://threa.io/guide/${a.slug}.md)`)

    const full = read("llms-full.txt")
    for (const a of articles) expect(full).toContain(`*Source: https://threa.io/guide/${a.slug}*\n\n# ${a.title}\n`)

    const routes = JSON.parse(read("_routes.json")) as { include: string[] }
    expect(routes.include).toEqual(expect.arrayContaining(["/guide", "/guide/*"]))
  })
})

describe("user guide search index", () => {
  test("links every heading to an id that exists on its page", () => {
    const headings = index.filter((e) => e.kind === "heading")
    expect(headings.length).toBeGreaterThan(0)
    for (const h of headings) {
      const [path, id] = h.url.split("#")
      const html = read(`${path!.slice(1)}/index.html`)
      expect(html).toContain(`id="${id}"`)
    }
  })
})

describe("rehypeAppLinks", () => {
  type Node = Parameters<ReturnType<typeof rehypeAppLinks>>[0]
  const link = (href: string): Node => ({
    type: "element",
    tagName: "a",
    properties: { href },
    children: [{ type: "text" }],
  })

  test("fails when an app: link names a destination the app does not know", () => {
    const tree: Node = { type: "root", children: [link("app:nowhere")] }
    expect(() => rehypeAppLinks({ appUrl: "https://app.example" })(tree)).toThrow(
      /not a destination the app understands/
    )
  })
})
