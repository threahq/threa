/**
 * Pure helpers that walk a ProseMirror JSON tree and pull out structural
 * references (attachment IDs, share pointers, etc.) for downstream access
 * checks and projection writes.
 */

import {
  type JSONContent,
  actorTypeFromMentionId,
  isResolvedChannelLinkId,
  isResolvedMentionId,
  linkFaviconHost,
} from "@threahq/types"
import { buildGiphyHref, giphyPointerLabel, memoPointerLabel, parseGiphyHref } from "./pointer-urls"

/**
 * Resolved actor references for CONSUMERS (notifications, agent/bot dispatch).
 * `actorType` is derived from the id prefix, which is authoritative (INV-64) —
 * the node's `mentionType`/`slug` are display labels and never drive a decision.
 * Broadcast sentinels map to `{ actorType: "broadcast", actorId: sentinel }`.
 * Mention nodes whose id is still a bare slug (unresolved) are skipped — they
 * only appear before the ingestion resolver runs. Deduped by `actorId`.
 */
export function collectMentionSlugs(content: JSONContent): string[] {
  const slugs: string[] = []
  const walk = (node: JSONContent): void => {
    if (node.type === "mention" && typeof node.attrs?.slug === "string" && node.attrs.slug.length > 0) {
      slugs.push(node.attrs.slug)
    }
    for (const child of node.content ?? []) walk(child)
  }
  walk(content)
  return slugs
}

export function collectMentionActorRefs(
  content: JSONContent
): Array<{ actorType: "user" | "persona" | "bot" | "broadcast"; actorId: string }> {
  const seen = new Set<string>()
  const refs: Array<{ actorType: "user" | "persona" | "bot" | "broadcast"; actorId: string }> = []

  const walk = (node: JSONContent): void => {
    if (node.type === "mention") {
      const id = node.attrs?.id
      if (typeof id === "string" && id.length > 0) {
        const actorType = actorTypeFromMentionId(id)
        if (actorType !== null && !seen.has(id)) {
          seen.add(id)
          refs.push({ actorType, actorId: id })
        }
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return refs
}

/**
 * Resolved stream ids from `channelLink` nodes (id has the `stream_` prefix).
 * Unresolved (bare-slug) channel links are skipped. Deduped, first-seen order.
 */
export function collectChannelStreamIds(content: JSONContent): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []

  const walk = (node: JSONContent): void => {
    if (node.type === "channelLink") {
      const id = node.attrs?.id
      if (typeof id === "string" && id.length > 0 && isResolvedChannelLinkId(id) && !seen.has(id)) {
        seen.add(id)
        ordered.push(id)
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return ordered
}

/**
 * Slugs of mention nodes whose id is unresolved (a bare slug, no prefix) — the
 * input the ingestion resolver needs to look up. Excludes broadcast slugs
 * (`here`/`channel`), which resolve to a sentinel without a DB lookup.
 * Lowercased (slug lookups are case-insensitive) and deduped.
 */
export function collectUnresolvedMentionSlugs(content: JSONContent): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []

  const walk = (node: JSONContent): void => {
    if (node.type === "mention") {
      const id = node.attrs?.id
      const slug = node.attrs?.slug
      if (typeof id === "string" && typeof slug === "string" && slug.length > 0 && !isResolvedMentionId(id)) {
        const lower = slug.toLowerCase()
        if (lower !== "here" && lower !== "channel" && !seen.has(lower)) {
          seen.add(lower)
          ordered.push(lower)
        }
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return ordered
}

/**
 * Slugs of `channelLink` nodes whose id is unresolved — the resolver input for
 * channels. Lowercased and deduped.
 */
export function collectUnresolvedChannelLinkSlugs(content: JSONContent): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []

  const walk = (node: JSONContent): void => {
    if (node.type === "channelLink") {
      const id = node.attrs?.id
      const slug = node.attrs?.slug
      if (typeof id === "string" && typeof slug === "string" && slug.length > 0 && !isResolvedChannelLinkId(id)) {
        const lower = slug.toLowerCase()
        if (!seen.has(lower)) {
          seen.add(lower)
          ordered.push(lower)
        }
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return ordered
}

/**
 * Pure transformer: returns a NEW tree with `mention`/`channelLink` attrs
 * rewritten by `fn`. `fn` receives the node and returns replacement attrs, or
 * `undefined` to leave the node unchanged. Non-target nodes are copied
 * structurally (only `content` is recursed); all other fields are preserved.
 */
export function mapMentionAndChannelNodes(
  content: JSONContent,
  fn: (node: JSONContent) => Record<string, unknown> | undefined
): JSONContent {
  const map = (node: JSONContent): JSONContent => {
    let next = node
    if (node.type === "mention" || node.type === "channelLink") {
      const newAttrs = fn(node)
      if (newAttrs !== undefined) {
        next = { ...node, attrs: newAttrs }
      }
    }
    if (next.content) {
      next = { ...next, content: next.content.map(map) }
    }
    return next
  }

  return map(content)
}

/**
 * Message IDs this document explicitly quote-replies to, read from the
 * `quoteReply` node attrs (so it works for any language/script — no markdown
 * pattern matching, INV-54). Dedupes preserving first-seen order. Private
 * quotes are skipped: the author couldn't read their source when sending.
 */
export function collectQuoteReplyMessageIds(content: JSONContent): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []

  const walk = (node: JSONContent): void => {
    if (node.type === "quoteReply" && node.attrs?.private !== true) {
      const messageId = node.attrs?.messageId
      if (typeof messageId === "string" && messageId.length > 0 && !seen.has(messageId)) {
        seen.add(messageId)
        ordered.push(messageId)
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return ordered
}

/**
 * Agent ids credited by `agentBlock` nodes anywhere in the tree, in document
 * order, deduped. The id is authoritative (INV-64); `authorName` is display.
 */
export function collectAgentBlockAuthorIds(content: JSONContent): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []

  const walk = (node: JSONContent): void => {
    if (node.type === "agentBlock") {
      const authorId = node.attrs?.authorId
      if (typeof authorId === "string" && authorId.length > 0 && !seen.has(authorId)) {
        seen.add(authorId)
        ordered.push(authorId)
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return ordered
}

const BARE_URL_IN_TEXT = /https?:\/\/[^\s<>"[\]]+/g

function trimPlaintextUrl(url: string): string {
  let trimmed = url
  while (true) {
    const withoutPunctuation = trimmed.replace(/[.,;:!?]+$/, "")
    const opens = (withoutPunctuation.match(/\(/g) ?? []).length
    const closes = (withoutPunctuation.match(/\)/g) ?? []).length
    const next =
      closes > opens && withoutPunctuation.endsWith(")") ? withoutPunctuation.slice(0, -1) : withoutPunctuation
    if (next === trimmed) return trimmed
    trimmed = next
  }
}

/**
 * An inline Giphy embed lifted from the node tree. Mirrors the `giphyEmbed`
 * node attrs; `title` falls back to `""` when the node carried none.
 */
export interface GiphyEmbedRef {
  giphyUrl: string
  title: string
  width?: number
  height?: number
}

/**
 * Inline Giphy GIFs (`giphyEmbed` nodes), de-duplicated by `giphyUrl` with the
 * first occurrence's title winning. Reads the node attrs directly rather than
 * re-parsing the `[title](giphy:…)` markdown serialization.
 */
export function collectGiphyEmbeds(content: JSONContent): GiphyEmbedRef[] {
  const refs: GiphyEmbedRef[] = []
  const seen = new Set<string>()

  const walk = (node: JSONContent): void => {
    if (node.type === "giphyEmbed") {
      const giphyUrl = node.attrs?.giphyUrl
      if (typeof giphyUrl === "string" && giphyUrl.length > 0 && !seen.has(giphyUrl)) {
        seen.add(giphyUrl)
        const title = node.attrs?.title
        const width = node.attrs?.width
        const height = node.attrs?.height
        refs.push({
          giphyUrl,
          title: typeof title === "string" ? title : "",
          width: typeof width === "number" ? width : undefined,
          height: typeof height === "number" ? height : undefined,
        })
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return refs
}

export function extractGiphyRefs(content: JSONContent): GiphyEmbedRef[] {
  return collectGiphyEmbeds(content).flatMap((embed) => {
    const pointer = parseGiphyHref(buildGiphyHref(embed))
    return pointer ? [{ ...pointer, title: giphyPointerLabel(embed.title) }] : []
  })
}

export interface MemoEmbedRef {
  memoId: string
  title: string
}

export function extractMemoRefs(content: JSONContent): MemoEmbedRef[] {
  const refs: MemoEmbedRef[] = []
  const seen = new Set<string>()

  const walk = (node: JSONContent): void => {
    if (node.type === "memoEmbed") {
      const memoId = node.attrs?.memoId
      if (typeof memoId === "string" && memoId.length > 0 && !seen.has(memoId)) {
        seen.add(memoId)
        refs.push({ memoId, title: memoPointerLabel(node.attrs?.title) })
      }
    }
    for (const child of node.content ?? []) walk(child)
  }

  walk(content)
  return refs
}

export function collectMemoEmbedIds(content: JSONContent): string[] {
  return extractMemoRefs(content).map((ref) => ref.memoId)
}

/**
 * External (http/https) URLs the document points at, in document order,
 * INCLUDING duplicates — callers dedup and ref-count.
 *
 * Reads from the node tree, never serialized markdown: a `link` mark's `href`
 * is the authoritative target — returned verbatim — and is immune to the
 * emphasis markers that contaminate a regex over markdown (a bold URL
 * serializes to `**https://x**`, whose trailing `**` leaks into the captured
 * string). Link marks are read off EVERY node type, not just text: stored
 * documents exist where a parser quirk turned `[#1358](https://…)` into a
 * `channelLink` node carrying the href as a mark, and contentJson at rest is
 * immutable — the href must still surface. Text nodes that are NOT inside a
 * link mark are scanned for plain-text URLs (pasted without an autolink);
 * those pick up trailing sentence punctuation from the prose around them, so
 * it's trimmed — a thing we must never do to an authoritative href, whose
 * final `!`/`.`/etc. may be significant. Custom-protocol links
 * (`giphy:`/`memo:`/`attachment:`/`quote:`) are excluded by the `https?:` gate.
 */
export function collectLinkUrls(content: JSONContent): string[] {
  const urls: string[] = []

  const walk = (node: JSONContent): void => {
    const linkMarks = (node.marks ?? []).filter((mark) => mark.type === "link")
    if (linkMarks.length > 0) {
      for (const mark of linkMarks) {
        const href = mark.attrs?.href
        if (typeof href === "string" && /^https?:\/\//i.test(href)) urls.push(href)
      }
    } else if (node.type === "text" && typeof node.text === "string") {
      for (const match of node.text.matchAll(BARE_URL_IN_TEXT)) urls.push(trimPlaintextUrl(match[0]))
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return urls
}

/**
 * Skips `uploading`/`error` nodes to mirror the markdown serializer's omission
 * rule (markdown.ts), and dedupes preserving first-seen order.
 */
export function collectAttachmentReferenceIds(content: JSONContent): string[] {
  return collectSettledAttachmentIds(content, () => true)
}

export function collectInlineAttachmentIds(content: JSONContent): string[] {
  return collectSettledAttachmentIds(content, (node) => node.attrs?.display === "inline")
}

function collectSettledAttachmentIds(content: JSONContent, include: (node: JSONContent) => boolean): string[] {
  const seen = new Set<string>()
  const ordered: string[] = []

  const walk = (node: JSONContent): void => {
    if (node.type === "attachmentReference" && include(node)) {
      const status = node.attrs?.status
      const id = node.attrs?.id
      if (typeof id === "string" && id.length > 0 && status !== "uploading" && status !== "error") {
        if (!seen.has(id)) {
          seen.add(id)
          ordered.push(id)
        }
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return ordered
}

/**
 * Turns every `mention`/`channelLink` whose id is still a bare slug back into
 * the literal `@slug`/`#slug` text it was parsed from. Run after resolution, so
 * a token that names nothing is stored as prose, not as a reference to nobody.
 */
export function unresolvedTriggersToText(content: JSONContent): { contentJson: JSONContent; changed: boolean } {
  let changed = false

  const map = (node: JSONContent): JSONContent => {
    const sigil = unresolvedTriggerSigil(node)
    if (sigil) {
      changed = true
      return { type: "text", text: `${sigil}${node.attrs!.slug}`, ...(node.marks ? { marks: node.marks } : {}) }
    }
    return node.content ? { ...node, content: node.content.map(map) } : node
  }

  const next = map(content)
  return { contentJson: changed ? next : content, changed }
}

function unresolvedTriggerSigil(node: JSONContent): "@" | "#" | null {
  const id = node.attrs?.id
  if (typeof id !== "string" || typeof node.attrs?.slug !== "string") return null
  if (node.type === "mention" && !isResolvedMentionId(id)) return "@"
  if (node.type === "channelLink" && !isResolvedChannelLinkId(id)) return "#"
  return null
}

export interface DocEmbedRef {
  docId: string
  /** The title the chip was sent with; empty when the doc was untitled. */
  title: string
}

/** Inline `docEmbed` nodes, de-duplicated by doc id in first-seen order, first title wins. */
export function collectDocEmbeds(content: JSONContent): DocEmbedRef[] {
  const refs: DocEmbedRef[] = []
  const seen = new Set<string>()

  const walk = (node: JSONContent): void => {
    if (node.type === "docEmbed") {
      const docId = node.attrs?.docId
      if (typeof docId === "string" && docId.length > 0 && !seen.has(docId)) {
        seen.add(docId)
        refs.push({ docId, title: typeof node.attrs?.title === "string" ? node.attrs.title : "" })
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }

  walk(content)
  return refs
}

/** Doc ids from inline `docEmbed` nodes, de-duplicated in first-seen order. */
export function collectDocEmbedIds(content: JSONContent): string[] {
  return collectDocEmbeds(content).map((ref) => ref.docId)
}

/** Origins of http(s) `link` mark hrefs, de-duplicated in first-seen order. */
export function collectExternalLinkOrigins(content: JSONContent): string[] {
  const origins = new Set<string>()

  const walk = (node: JSONContent): void => {
    for (const mark of node.marks ?? []) {
      const href = mark.type === "link" ? mark.attrs?.href : undefined
      if (typeof href === "string" && linkFaviconHost(href)) origins.add(new URL(href).origin)
    }
    for (const child of node.content ?? []) walk(child)
  }

  walk(content)
  return [...origins]
}
