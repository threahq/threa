import { parseMarkdown, serializeToMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"

/** What a deleted message holds in place of its text: the parser's empty document and no markdown. */
export const DELETED_MESSAGE_CONTENT: { contentJson: JSONContent; contentMarkdown: string } = {
  contentJson: parseMarkdown(""),
  contentMarkdown: "",
}

/** A `[@Name](user:<id>)` or `[#name](channel:<id>)` link whose id is the source's own. */
export interface ContentPointer {
  kind: "user" | "channel"
  externalId: string
}

export interface ParsedMessageContent {
  json: JSONContent
  pointers: ContentPointer[]
  formatted: boolean
}

export type PointerResolver = (pointer: ContentPointer) => string | null

const SIGILS = { user: "@", channel: "#" } as const

function linkPointer(node: JSONContent): ContentPointer | null {
  if (node.type !== "text") return null
  const href = node.marks?.find((mark) => mark.type === "link")?.attrs?.href
  if (typeof href !== "string") return null
  if (href.startsWith("user:")) return { kind: "user", externalId: href.slice("user:".length) }
  if (href.startsWith("channel:")) return { kind: "channel", externalId: href.slice("channel:".length) }
  return null
}

function samePointer(a: ContentPointer | null, b: ContentPointer): boolean {
  return a !== null && a.kind === b.kind && a.externalId === b.externalId
}

function withoutLink(node: JSONContent): JSONContent {
  const marks = node.marks?.filter((mark) => mark.type !== "link") ?? []
  const { marks: _dropped, ...rest } = node
  return marks.length > 0 ? { ...rest, marks } : rest
}

function pointerNode(kind: ContentPointer["kind"], recordId: string, slug: string): JSONContent {
  return kind === "user"
    ? { type: "mention", attrs: { id: recordId, slug, mentionType: "user" } }
    : { type: "channelLink", attrs: { id: recordId, slug } }
}

/**
 * The parser turns a pointer link whose id carries a record prefix into a node and leaves any other id as a link
 * mark, so both shapes name a source id here. Broadcast mentions pass through; persona and bot ids name nothing a
 * source can map.
 */
function rewriteNodePointer(node: JSONContent, resolve: PointerResolver): JSONContent {
  const id = node.attrs?.id
  // oxlint-disable-next-line threa/mention-identity-by-id -- an unmapped pointer falls back to its @slug/#slug text label
  const slug = node.attrs?.slug
  if (typeof id !== "string" || typeof slug !== "string") return node
  if (node.type === "mention" && node.attrs?.mentionType === "broadcast") return node
  const kind = node.type === "mention" ? "user" : "channel"
  const resolvable = node.type === "channelLink" || node.attrs?.mentionType === "user"
  const recordId = resolvable ? resolve({ kind, externalId: id }) : null
  if (recordId) return { ...node, attrs: { ...node.attrs, id: recordId } }
  return { type: "text", text: `${SIGILS[kind]}${slug}`, ...(node.marks ? { marks: node.marks } : {}) }
}

function rewriteInline(nodes: JSONContent[], resolve: PointerResolver): JSONContent[] {
  const out: JSONContent[] = []
  let i = 0
  while (i < nodes.length) {
    const node = nodes[i]!
    const pointer = linkPointer(node)
    if (pointer) {
      let end = i + 1
      while (end < nodes.length && samePointer(linkPointer(nodes[end]!), pointer)) end++
      const run = nodes.slice(i, end)
      const label = run.map((part) => part.text ?? "").join("")
      const slug = label.startsWith(SIGILS[pointer.kind]) ? label.slice(1) : label
      const recordId = slug ? resolve(pointer) : null
      if (recordId) out.push(pointerNode(pointer.kind, recordId, slug))
      else out.push(...run.map(withoutLink))
      i = end
      continue
    }
    if (node.type === "mention" || node.type === "channelLink") out.push(rewriteNodePointer(node, resolve))
    else out.push(node.content ? { ...node, content: rewriteInline(node.content, resolve) } : node)
    i++
  }
  return out
}

function rewrite(json: JSONContent, resolve: PointerResolver): JSONContent {
  return json.content ? { ...json, content: rewriteInline(json.content, resolve) } : json
}

/**
 * The parser retries every `[` up to its next `]`, and on to the next `)` when a `(` follows, so its work on bracket
 * forms is the sum of those distances. 100,000 keeps a 40,000-character message under about 50 ms; unclosed brackets
 * at that length otherwise take seconds on the event loop.
 */
const BRACKET_SCAN_BUDGET = 100_000

function bracketScanCost(markdown: string): number {
  let cost = 0
  let close = markdown.length
  let hrefEnd = markdown.length
  let paren = markdown.length
  for (let i = markdown.length - 1; i >= 0; i--) {
    const char = markdown[i]
    if (char === ")") paren = i
    else if (char === "]") {
      close = i
      hrefEnd = paren
    } else if (char === "[") cost += close - i + (markdown[close + 1] === "(" ? hrefEnd - close : 0)
  }
  return cost
}

function plainText(markdown: string): JSONContent {
  const lines = markdown.split("\n").filter((line) => line.length > 0)
  return { type: "doc", content: lines.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) }
}

/**
 * Parses outside the batch transaction, so the per-source lock is never held across parsing. Bare `@name`, `#name`
 * and `/command` stay text: a source names people and channels only through pointer links. A message over the
 * bracket budget is stored as its text, unformatted and with its pointers unresolved.
 */
export function parseMessageContent(markdown: string): ParsedMessageContent {
  if (bracketScanCost(markdown) > BRACKET_SCAN_BUDGET) {
    return { json: plainText(markdown), pointers: [], formatted: false }
  }
  const json = parseMarkdown(markdown, () => null, undefined, {
    enableSlashCommands: false,
    isKnownChannel: () => false,
  })
  const pointers: ContentPointer[] = []
  rewrite(json, (pointer) => {
    pointers.push(pointer)
    return null
  })
  return { json, pointers, formatted: true }
}

/** Points each mention at its record id; one the resolver cannot map becomes its `@Name` / `#name` text (INV-64). */
export function resolveMessageContent(
  parsed: ParsedMessageContent,
  resolve: PointerResolver
): { contentJson: JSONContent; contentMarkdown: string } {
  const contentJson = rewrite(parsed.json, resolve)
  return { contentJson, contentMarkdown: serializeToMarkdown(contentJson) }
}
