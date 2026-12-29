import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { groupGuideArticles, loadGuideArticles } from "@threahq/user-guide"
import TurndownService from "turndown"

import { MIRROR_PREFIX } from "../functions/_middleware"

const SITE = "https://threa.io"
const dist = (p: string) => fileURLToPath(new URL(`../dist/${p}`, import.meta.url))

const TOKEN_DEFAULTS: Record<string, string> = {
  baseUrl: "https://app.threa.io",
  workspaceId: "YOUR_WORKSPACE_ID",
  apiKey: "YOUR_API_KEY",
}

interface Page {
  route: string
  html: string
  md: string
  title: string
  blurb: string
}

const PAGES: Page[] = [
  {
    route: "/developers",
    html: "developers/index.html",
    md: "developers/index.md",
    title: "Overview & quickstart",
    blurb: "What the API covers, base URL, and a quickstart from key to first search.",
  },
  {
    route: "/developers/quickstart",
    html: "developers/quickstart/index.html",
    md: "developers/quickstart.md",
    title: "Quickstart",
    blurb: "From an API key to your first memo search, one step at a time.",
  },
  {
    route: "/developers/authentication",
    html: "developers/authentication/index.html",
    md: "developers/authentication.md",
    title: "Authentication",
    blurb: "Bearer keys, the three key kinds (threa_uk_/threa_bk_), scopes, and how missing scopes fail.",
  },
  {
    route: "/developers/reference",
    html: "developers/reference/index.html",
    md: "developers/reference.md",
    title: "API reference",
    blurb: "Every endpoint with parameters, request/response shapes, scopes, and a curl example.",
  },
  {
    route: "/developers/markdown",
    html: "developers/markdown/index.html",
    md: "developers/markdown.md",
    title: "Markdown",
    blurb:
      "The message content format: standard markdown plus the user:/channel:/attachment:/memo: link schemes for mentions, channels, files, and memos.",
  },
  {
    route: "/developers/versioning",
    html: "developers/versioning/index.html",
    md: "developers/versioning.md",
    title: "Versioning",
    blurb:
      "Date-based API versions pinned per key at mint, overridable with the Threa-Version header, breaking vs additive changes, and the support window.",
  },
  {
    route: "/developers/operations",
    html: "developers/operations/index.html",
    md: "developers/operations.md",
    title: "Operations",
    blurb: "Error shapes, cursor pagination, idempotent sends, rate limits, and CORS.",
  },
  {
    route: "/developers/cli",
    html: "developers/cli/index.html",
    md: "developers/cli.md",
    title: "CLI & MCP server",
    blurb:
      "The threa command-line tool and its MCP server: install from the repo, configure one workspace binding, the noun-verb command surface, and agent integration.",
  },
  {
    route: "/developers/incoming-webhooks",
    html: "developers/incoming-webhooks/index.html",
    md: "developers/incoming-webhooks.md",
    title: "Incoming webhooks",
    blurb:
      "Secret URLs that post into one channel or scratchpad as a bot: the native JSON endpoint, the Slack-compatible one and what it translates, limits, and sender setup.",
  },
  {
    route: "/developers/app-links",
    html: "developers/app-links/index.html",
    md: "developers/app-links.md",
    title: "Linking into the app",
    blurb: "Links that open a page or settings tab in a given workspace: the /go URL shape and every place it accepts.",
  },
  {
    route: "/developers/recipes",
    html: "developers/recipes/index.html",
    md: "developers/recipes.md",
    title: "Recipes",
    blurb: "Worked examples: memo search with provenance, CI notifications, and a full bot-runtime agent loop.",
  },
  {
    route: "/developers/feature-requests",
    html: "developers/feature-requests/index.html",
    md: "developers/feature-requests.md",
    title: "Feature requests",
    blurb: "Where to ask for missing endpoints or scopes (GitHub issues on threahq/threa).",
  },
]

const SITE_PAGES: Page[] = [
  {
    route: "/",
    html: "index.html",
    md: "index.md",
    title: "Threa",
    blurb: "The product: chat with a memory underneath, the board, and bring-your-own-agent.",
  },
  {
    route: "/about",
    html: "about/index.html",
    md: "about.md",
    title: "About Threa",
    blurb: "What the product is, who builds it, and why.",
  },
  {
    route: "/encryption",
    html: "encryption/index.html",
    md: "encryption.md",
    title: "Sealed scratchpads",
    blurb: "End-to-end encrypted scratchpads: what is sealed, how to turn it on, and what it costs.",
  },
  {
    route: "/bot",
    html: "bot/index.html",
    md: "bot.md",
    title: "Why Threa visited your site",
    blurb: "For site owners: why Threa requests web pages, how to block it, and how to reach us.",
  },
]

const GUIDE_ARTICLES = loadGuideArticles()
const GUIDE_INDEX: Page = {
  route: "/guide",
  html: "guide/index.html",
  md: "guide/index.md",
  title: "User guide",
  blurb: "Every article in the guide, by topic.",
}
const GUIDE_ARTICLE_PAGES: Array<Page & { body: string }> = GUIDE_ARTICLES.map((a) => ({
  route: `/guide/${a.slug}`,
  html: `guide/${a.slug}/index.html`,
  md: `guide/${a.slug}.md`,
  title: a.title,
  blurb: a.summary,
  body: a.body,
}))
const GUIDE_PAGES: Page[] = [GUIDE_INDEX, ...GUIDE_ARTICLE_PAGES]

const ALL_PAGES = [...PAGES, ...SITE_PAGES, ...GUIDE_PAGES]

type DomNode = TurndownService.Node & {
  classList: { contains(c: string): boolean }
  querySelector(sel: string): DomNode | null
  querySelectorAll(sel: string): Iterable<DomNode>
  getAttribute(name: string): string | null
  textContent: string | null
  innerHTML: string
  parentNode: DomNode | null
  children: Iterable<DomNode>
  nodeName: string
}

const hasClass = (node: TurndownService.Node, cls: string) => (node as DomNode).classList?.contains(cls) ?? false

const qsa = (el: DomNode, sel: string): DomNode[] => Array.from(el.querySelectorAll(sel)) as DomNode[]
const childrenWithClass = (el: DomNode, cls: string): DomNode[] =>
  (Array.from(el.children) as DomNode[]).filter((c) => c.classList?.contains(cls))

const inline = new TurndownService({ codeBlockStyle: "fenced" })
inline.remove("button")
const cellText = (cell: DomNode) => inline.turndown(cell.innerHTML).replace(/\n+/g, " ").replace(/\|/g, "\\|").trim()

function createConverter(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
  })
  td.addRule("decorative", {
    filter: (node) => (node as DomNode).getAttribute?.("data-decorative") !== null,
    replacement: () => "",
  })
  td.remove("script")
  td.remove("style")
  td.remove("button")

  td.addRule("eyebrow", {
    filter: (node) =>
      (node.nodeName === "P" && hasClass(node, "eyebrow")) ||
      (node.nodeName === "DIV" && hasClass(node, "section-meta")),
    replacement: () => "",
  })

  td.addRule("pg-block", {
    filter: (node) => hasClass(node, "pg-block"),
    replacement: (_content, node) => {
      const el = node as DomNode
      const template = el.querySelector("[data-template]")?.getAttribute("data-template") ?? ""
      const lang =
        el
          .querySelector("pre")
          ?.getAttribute("class")
          ?.match(/lang-([\w-]+)/)?.[1] ?? ""
      const label = el.querySelector(".pg-lang")?.textContent?.trim()
      const caption = label && label !== lang ? `*${label}:*\n\n` : ""
      return `\n\n${caption}\`\`\`${lang}\n${template}\n\`\`\`\n\n`
    },
  })

  td.addRule("math-render", {
    filter: (node) => node.nodeName === "DIV" && hasClass(node, "math-render"),
    replacement: () => "",
  })

  td.addRule("note", {
    filter: (node) => node.nodeName === "DIV" && hasClass(node, "note"),
    replacement: (content) => {
      const lines = content.trim().split("\n")
      if (lines[0]?.startsWith("**")) lines[0] = lines[0].replace(/^(\*\*[^*]+\*\*) ?/, "$1 — ")
      return `\n\n${lines.map((l) => `> ${l}`).join("\n")}\n\n`
    },
  })

  td.addRule("keytype-use", {
    filter: (node) => node.nodeName === "DIV" && hasClass(node, "use"),
    replacement: (content) => `\n\n${content.trim().replace(/^\*\*([^*]+)\*\*\s*/, "**$1:** ")}\n\n`,
  })

  td.addRule("docs-table", {
    filter: (node) => node.nodeName === "TABLE",
    replacement: (_content, node) => {
      const el = node as DomNode
      const headers = qsa(el, "thead th").map(cellText)
      const rows = qsa(el, "tbody tr").map((tr) => `| ${qsa(tr, "td").map(cellText).join(" | ")} |`)
      return `\n\n| ${headers.join(" | ")} |\n| ${headers.map(() => "---").join(" | ")} |\n${rows.join("\n")}\n\n`
    },
  })

  td.addRule("api-props", {
    filter: (node) => node.nodeName === "DIV" && hasClass(node, "api-props"),
    replacement: (_content, node) => `\n\n${renderProps(node as DomNode, 0)}\n\n`,
  })

  td.addRule("api-op-head", {
    filter: (node) => node.nodeName === "DIV" && hasClass(node, "api-op-head"),
    replacement: (_content, node) => {
      const el = node as DomNode
      const method = el.querySelector(".api-method")?.textContent?.trim() ?? ""
      const path = el.querySelector(".api-path")?.textContent?.trim() ?? ""
      return `\n\n### ${method} ${path}\n\n`
    },
  })

  td.addRule("api-op-title", {
    filter: (node) => node.nodeName === "H3" && hasClass(node, "api-op-title"),
    replacement: (content) => `\n\n**${content.trim()}**\n\n`,
  })

  td.addRule("api-scopes", {
    filter: (node) => node.nodeName === "P" && hasClass(node, "api-scopes"),
    replacement: (_content, node) => {
      const el = node as DomNode
      const scopes = qsa(el, "code.api-scope").map((c) => `\`${c.textContent?.trim()}\``)
      return `\n\nRequired scope: ${scopes.length ? scopes.join(", ") : "none, any valid key works"}\n\n`
    },
  })

  td.addRule("li-heading", {
    filter: (node) => {
      if (!/^H[2-6]$/.test(node.nodeName)) return false
      for (let p = (node as DomNode).parentNode; p; p = p.parentNode) {
        if (p.nodeName === "LI") return true
      }
      return false
    },
    replacement: (content) => `**${content.trim()}**\n\n`,
  })

  return td
}

function renderProps(propsEl: DomNode, depth: number): string {
  const indent = "  ".repeat(depth)
  const lines: string[] = []
  for (const prop of childrenWithClass(propsEl, "api-prop")) {
    const head = childrenWithClass(prop, "api-prop-head")[0]
    const name = head?.querySelector(".api-prop-name")?.textContent?.trim() ?? ""
    const type = head?.querySelector(".api-prop-type")?.textContent?.trim() ?? ""
    const required = head?.querySelector(".api-req") ? ", required" : ""
    const note = childrenWithClass(prop, "api-prop-note")[0]?.textContent?.trim()
    const desc = childrenWithClass(prop, "api-prop-desc")[0]?.textContent?.trim()
    const detail = [note, desc].filter(Boolean).join(". ")
    lines.push(`${indent}- \`${name}\` (${type}${required})${detail ? ` — ${detail}` : ""}`)
    const nest = childrenWithClass(prop, "api-nest")[0]
    const nested = nest && childrenWithClass(nest, "api-props")[0]
    if (nested) lines.push(renderProps(nested, depth + 1))
  }
  return lines.join("\n")
}

function rewriteLinks(markdown: string): string {
  return markdown.replace(/\]\((\/[^)#\s]*)(#[^)\s]*)?\)/g, (_m, path: string, hash = "") => {
    const page = ALL_PAGES.find((p) => p.route === path)
    if (page) return `](${SITE}/${page.md}${hash})`
    return `](${SITE}${path}${hash})`
  })
}

function createPageConverter(): TurndownService {
  const td = createConverter()
  td.addRule("chrome", {
    filter: (node) => /^(svg|header|nav|footer|form)$/i.test(node.nodeName),
    replacement: () => "",
  })
  td.addRule("heading-break", {
    filter: (node) => node.nodeName === "BR",
    replacement: (_content, node) => {
      for (let p = (node as DomNode).parentNode; p; p = p.parentNode) {
        if (/^H[1-6]$/.test(p.nodeName)) return " "
      }
      return "  \n"
    },
  })
  return td
}

function extract(page: Page, html: string): { body: string; converter: TurndownService } {
  if (SITE_PAGES.includes(page)) {
    const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)?.[1]
    if (!body) throw new Error(`No <body> in ${page.html}`)
    return { body, converter: createPageConverter() }
  }
  const article = html.match(/<article class="docs-article[^"]*">([\s\S]*?)<\/article>/)?.[1]
  if (!article) {
    throw new Error(`No <article class="docs-article…"> in ${page.html} — did DocsLayout.astro change its wrapper?`)
  }
  return { body: article, converter: createConverter() }
}

function pageToMarkdown(page: Page): string {
  const html = readFileSync(dist(page.html), "utf8")
  const { body, converter } = extract(page, html)

  let md = converter.turndown(body)
  md = md.replace(/\{\{(baseUrl|workspaceId|apiKey)\}\}/g, (_m, name: string) => TOKEN_DEFAULTS[name])
  md = md
    .split("```")
    .map((seg, i) =>
      i % 2 === 1 ? seg.replace(/\/workspaces\/\{workspaceId\}/g, `/workspaces/${TOKEN_DEFAULTS.workspaceId}`) : seg
    )
    .join("```")
  md = rewriteLinks(md)
  md = md.replace(/\n{3,}/g, "\n\n").trim()

  const notes = SITE_PAGES.includes(page)
    ? "Markdown mirror generated from the page above; product mockups are omitted. Developer docs start at https://threa.io/llms.txt."
    : "Markdown mirror generated from the page above. YOUR_WORKSPACE_ID is the ws_… id in the app URL after /w/; YOUR_API_KEY is a key from Settings > API keys."
  return withMirrorHeader(page, notes, md)
}

function withMirrorHeader(page: Page, notes: string, md: string): string {
  const header = ["---", `source: ${SITE}${page.route}`, `notes: ${notes}`, "---"].join("\n")
  const mirror = `${header}\n\n${md}\n`
  if (!mirror.startsWith(MIRROR_PREFIX)) {
    throw new Error(`${page.md} does not start with the mirror front matter the middleware matches on`)
  }
  return mirror
}

const GUIDE_APP_LINKS =
  "An app:<page> link (app:memory, app:settings/ai) names a place inside the Threa app; it opens from the app, not from here."
const GUIDE_NOTES = `Rough draft of the Threa user guide, generated from the article's own markdown. ${GUIDE_APP_LINKS} The developer docs start at https://threa.io/llms.txt.`

function guideIndexMarkdown(): string {
  const sections = groupGuideArticles(GUIDE_ARTICLES).flatMap((section) => [
    `## ${section.title}`,
    section.articles.map((a) => `- [${a.title}](/guide/${a.slug}): ${a.summary}`).join("\n"),
  ])
  return ["# Threa user guide", ...sections].join("\n\n")
}

function guideToMarkdown(page: Page, body: string): string {
  return withMirrorHeader(page, GUIDE_NOTES, rewriteLinks(body))
}

const missing = ALL_PAGES.filter((p) => !existsSync(dist(p.html)))
if (missing.length) {
  throw new Error(`Built pages missing from dist (run astro build first): ${missing.map((p) => p.html).join(", ")}`)
}

const DOCS_AREAS = ["developers", "guide"]
const builtPages = DOCS_AREAS.flatMap((area) =>
  readdirSync(dist(area), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => `${area}/${e.name}/index.html`)
    .concat(`${area}/index.html`)
).concat(
  readdirSync(dist("."), { withFileTypes: true })
    .filter((e) => (e.isDirectory() ? !DOCS_AREAS.includes(e.name) : e.name.endsWith(".html")))
    .map((e) => (e.isDirectory() ? `${e.name}/index.html` : e.name))
    .filter((html) => existsSync(dist(html)))
)
const routes = JSON.parse(readFileSync(dist("_routes.json"), "utf8")) as { include: string[]; exclude: string[] }
const matches = (patterns: string[], route: string) =>
  patterns.some((pattern) =>
    new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`).test(route)
  )
const unroutable = ALL_PAGES.filter((p) => !matches(routes.include, p.route) || matches(routes.exclude, p.route))
if (unroutable.length) {
  throw new Error(
    `Page routes outside public/_routes.json, so markdown negotiation can't run for them: ${unroutable
      .map((p) => p.route)
      .join(", ")}`
  )
}

const unlisted = builtPages.filter((html) => html !== "404.html" && !ALL_PAGES.some((p) => p.html === html))
if (unlisted.length) {
  throw new Error(`Pages built without a PAGES/SITE_PAGES entry in scripts/build-llms.ts: ${unlisted.join(", ")}`)
}

const mirrors = PAGES.map((page) => {
  const md = pageToMarkdown(page)
  writeFileSync(dist(page.md), md)
  return { page, md }
})

for (const page of SITE_PAGES) writeFileSync(dist(page.md), pageToMarkdown(page))
writeFileSync(dist(GUIDE_INDEX.md), guideToMarkdown(GUIDE_INDEX, guideIndexMarkdown()))
const guideMirrors = GUIDE_ARTICLE_PAGES.map((page) => {
  const md = guideToMarkdown(page, page.body)
  writeFileSync(dist(page.md), md)
  return { page, md }
})

const llmsTxt = `# Threa

> Threa is AI-powered knowledge chat: conversations become preserved, searchable memos
> (decisions, context, provenance) that both Threa's own assistant and your agents can
> read. The public REST API lives at https://app.threa.io under
> /api/v1/workspaces/{workspaceId}/… and authenticates every request with
> "Authorization: Bearer <api key>". Keys are created in the app (Settings > API keys)
> and carry scopes; GET /me verifies a key with no scope required. How to use the app
> itself is in the user guide (rough draft) at https://threa.io/guide, listed below.

Threa is open source (https://github.com/threahq/threa) and self-hostable. Things
an agent can do over the API today:

- Search memos — the durable record of what a team decided and why — and follow
  provenance links back to the exact source messages.
- Send, edit, search, and delete messages; list streams, members, and users.
- Search attachments and read their extracted text.
- Run as a persistent workspace agent through the pull-based bot runtime: claim
  invocations, stream steps, post results. No inbound ports or webhooks needed,
  so it works from a laptop, CI, or anywhere with outbound HTTPS.

The \`threa\` CLI serves the same operations over MCP with \`threa mcp serve\` (stdio,
run locally — there is no hosted MCP endpoint), so an MCP client calls them as
tools. All docs below are markdown; the HTML pages under ${SITE}/developers
mirror them one-to-one, and every page route also answers
\`Accept: text/markdown\` with its mirror.

## Docs

${PAGES.map((p) => `- [${p.title}](${SITE}/${p.md}): ${p.blurb}`).join("\n")}

## User guide (rough draft)

How to use Threa as a person, not a developer. Still being written; expect gaps.

${GUIDE_PAGES.map((p) => `- [${p.title}](${SITE}/${p.md}): ${p.blurb}`).join("\n")}

## Machine-readable

- [OpenAPI 3.0 spec](${SITE}/openapi.json): the canonical contract — every endpoint, schema, scope, and error. This is the current version; each dated version has its own spec at ${SITE}/openapi/<version>.json.
- [Full docs in one file](${SITE}/llms-full.txt): the docs and user guide pages above concatenated
- [API catalog](${SITE}/.well-known/api-catalog): RFC 9727 linkset naming the spec, the docs, and this index
- [Agent skills index](${SITE}/.well-known/agent-skills/index.json): installable skills for working against a Threa workspace
- [auth.md](${SITE}/auth.md): how an agent obtains and uses a key

## Optional

${SITE_PAGES.map((p) => `- [${p.title}](${SITE}/${p.md}): ${p.blurb}`).join("\n")}
- [Source code](https://github.com/threahq/threa): the whole product, developed in the open
`

writeFileSync(dist("llms.txt"), llmsTxt)

const llmsFull = [
  `# Threa docs (full)\n\n> Concatenation of every page under ${SITE}/developers and ${SITE}/guide, generated at build.\n> Developer docs: the canonical API contract is the OpenAPI spec: ${SITE}/openapi.json\n> Developer docs placeholders: YOUR_WORKSPACE_ID is the ws_… id in the app URL after /w/; YOUR_API_KEY is a key from Settings > API keys.\n> User guide (rough draft): ${GUIDE_APP_LINKS}`,
  ...[...mirrors, ...guideMirrors].map(
    ({ page, md }) => `*Source: ${SITE}${page.route}*\n\n${md.replace(/^---\n[\s\S]*?\n---\n\n/, "")}`
  ),
].join("\n\n---\n\n")
writeFileSync(dist("llms-full.txt"), llmsFull)

console.log(
  `Wrote ${mirrors.length + guideMirrors.length} markdown mirrors, llms.txt, llms-full.txt (${(llmsFull.length / 1024).toFixed(0)} KB full)`
)
