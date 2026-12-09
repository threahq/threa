import {
  type JSONContent,
  actorTypeFromMentionId,
  isResolvedChannelLinkId,
  isResolvedMentionId,
  linkFaviconHost,
} from "@threahq/types"
import { buildGiphyHref, giphyPointerLabel, memoPointerLabel, parseGiphyHref } from "./pointer-urls"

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

export interface GiphyEmbedRef {
  giphyUrl: string
  title: string
  width?: number
  height?: number
}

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
  title: string
}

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

export function collectDocEmbedIds(content: JSONContent): string[] {
  return collectDocEmbeds(content).map((ref) => ref.docId)
}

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
