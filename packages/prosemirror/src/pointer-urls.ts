import type { ThreaQuoteReply } from "@threahq/types"

import {
  actorTypeFromMentionId,
  type ContentRange,
  isResolvedChannelLinkId,
  MENTION_ACTOR_TYPES,
  MENTION_BROADCAST_CHANNEL,
  MENTION_BROADCAST_HERE,
} from "@threahq/types"

export interface ReferencePin {
  version?: number | null
  range?: ContentRange | null
}

export interface QuoteHref extends ReferencePin {
  streamId: string
  messageId: string
  authorId: string
  actorType: string
  private?: boolean
}

export function buildQuoteHref(params: QuoteHref): string {
  if (params.private) return `quote:${params.streamId}/${params.messageId}?private=1`
  const query = buildReferenceQuery(params)
  if (!params.authorId) {
    return `quote:${params.streamId}/${params.messageId}${query}`
  }
  return `quote:${params.streamId}/${params.messageId}/${params.authorId}/${params.actorType}${query}`
}

export function parseQuoteHref(href: string): QuoteHref | null {
  if (!href.startsWith("quote:")) return null
  const split = splitReferenceQuery(href.slice("quote:".length))
  if (!split) return null
  const parts = split.path.split("/")
  if ((parts.length !== 2 && parts.length !== 4) || parts.some((part) => part.length === 0)) return null
  const query = href.indexOf("?")
  const isPrivate = query >= 0 && new URLSearchParams(href.slice(query + 1)).get("private") === "1"
  if (isPrivate) {
    if (parts.length !== 2 || split.pin.version !== null) return null
    return {
      streamId: parts[0],
      messageId: parts[1],
      authorId: "",
      actorType: "user",
      version: null,
      range: null,
      private: true,
    }
  }
  return {
    streamId: parts[0],
    messageId: parts[1],
    authorId: parts[2] ?? "",
    actorType: parts[3] ?? "user",
    version: split.pin.version,
    range: split.pin.range,
    private: false,
  }
}

export function privateQuoteAttrs(source: { streamId: string; messageId: string }): ThreaQuoteReply["attrs"] {
  return {
    messageId: source.messageId,
    streamId: source.streamId,
    authorName: "",
    authorId: "",
    actorType: "user",
    snippet: "",
    version: null,
    range: null,
    private: true,
  }
}

export interface SharedMessageHref extends ReferencePin {
  streamId: string
  messageId: string
  conversationId?: string
}

export function buildSharedMessageHref(params: SharedMessageHref): string {
  const query = buildReferenceQuery(params)
  if (!params.conversationId) {
    return `shared-message:${params.streamId}/${params.messageId}${query}`
  }
  return `shared-message:${params.streamId}/${params.messageId}/${params.conversationId}${query}`
}

export function parseSharedMessageHref(href: string): SharedMessageHref | null {
  if (!href.startsWith("shared-message:")) return null
  const split = splitReferenceQuery(href.slice("shared-message:".length))
  if (!split) return null
  const parts = split.path.split("/")
  if (parts.length < 2 || parts.length > 3) return null
  return {
    streamId: parts[0],
    messageId: parts[1],
    conversationId: parts[2] || undefined,
    version: split.pin.version,
    range: split.pin.range,
  }
}

function buildReferenceQuery(pin: ReferencePin): string {
  const version = pin.version ?? null
  const range = pin.range ?? null
  if (!isValidPin(version, range)) throw new Error(`Invalid reference pin: ${JSON.stringify({ version, range })}`)
  if (version === null) return ""
  if (range === null) return `?v=${version}`
  return `?v=${version}&r=${range.from}-${range.to}`
}

export function isValidPin(version: number | null, range: ContentRange | null): boolean {
  if (version !== null && (!Number.isSafeInteger(version) || version < 1)) return false
  if (range === null) return true
  if (version === null) return false
  return Number.isSafeInteger(range.from) && Number.isSafeInteger(range.to) && range.from >= 0 && range.from < range.to
}

function splitReferenceQuery(body: string): { path: string; pin: Required<ReferencePin> } | null {
  const queryAt = body.indexOf("?")
  if (queryAt < 0) return { path: body, pin: { version: null, range: null } }
  const path = body.slice(0, queryAt)
  const params = new URLSearchParams(body.slice(queryAt + 1))
  const rawVersion = params.get("v")
  const rawRange = params.get("r")
  if (rawVersion === null) {
    return rawRange === null ? { path, pin: { version: null, range: null } } : null
  }
  if (!/^\d+$/.test(rawVersion)) return null
  const version = Number(rawVersion)
  if (rawRange === null) return isValidPin(version, null) ? { path, pin: { version, range: null } } : null
  const match = rawRange.match(/^(\d+)-(\d+)$/)
  if (!match) return null
  const range = { from: Number(match[1]), to: Number(match[2]) }
  return isValidPin(version, range) ? { path, pin: { version, range } } : null
}

export interface MemoHref {
  memoId: string
}

export function buildMemoHref(params: MemoHref): string {
  return `memo:${params.memoId}`
}

export function parseMemoHref(href: string): MemoHref | null {
  if (!href.startsWith("memo:")) return null
  const memoId = href.slice("memo:".length)
  if (!/^[\w-]+$/.test(memoId)) return null
  return { memoId }
}

export interface DocHref {
  docId: string
  blockId?: string | null
}

export function buildDocHref(params: DocHref): string {
  return params.blockId ? `doc:${params.docId}#${params.blockId}` : `doc:${params.docId}`
}

export function parseDocHref(href: string): DocHref | null {
  const match = href.match(/^doc:([\w-]+)(?:#([\w-]+))?$/)
  if (!match) return null
  return { docId: match[1], blockId: match[2] ?? null }
}

export interface AgentBlockHref {
  authorId: string
}

const AGENT_BLOCK_AUTHOR_PREFIXES = ["persona_", "bot_"] as const

export function buildAgentBlockHref(params: AgentBlockHref): string {
  return `agent:${params.authorId}`
}

export function parseAgentBlockHref(href: string): AgentBlockHref | null {
  if (!href.startsWith("agent:")) return null
  const authorId = href.slice("agent:".length)
  if (!AGENT_BLOCK_AUTHOR_PREFIXES.some((prefix) => authorId.startsWith(prefix))) return null
  if (!/^[\w-]+$/.test(authorId)) return null
  return { authorId }
}

export interface GiphyHref {
  giphyUrl: string
  width?: number
  height?: number
}

export function buildGiphyHref(params: GiphyHref): string {
  const encoded = encodeURIComponent(params.giphyUrl).replace(/\(/g, "%28").replace(/\)/g, "%29")
  if (isPositiveInt(params.width) && isPositiveInt(params.height)) {
    return `giphy:${encoded}?w=${params.width}&h=${params.height}`
  }
  return `giphy:${encoded}`
}

function pointerLabel(title: unknown, fallback: string): string {
  return typeof title === "string" && title.length > 0 ? title : fallback
}

export function memoPointerLabel(title: unknown): string {
  return pointerLabel(title, "Memo")
}

export function docPointerLabel(title: unknown): string {
  return pointerLabel(title, "Doc")
}

export function giphyPointerLabel(title: unknown): string {
  return (
    pointerLabel(title, "GIF")
      .replace(/[[\]\\\n]/g, " ")
      .trim() || "GIF"
  )
}

export function parseGiphyHref(href: string): GiphyHref | null {
  if (!href.startsWith("giphy:")) return null
  const body = href.slice("giphy:".length)
  const queryIndex = body.indexOf("?")
  const encodedUrl = queryIndex >= 0 ? body.slice(0, queryIndex) : body
  let giphyUrl: string
  try {
    giphyUrl = decodeURIComponent(encodedUrl)
  } catch {
    return null
  }
  let parsed: URL
  try {
    parsed = new URL(giphyUrl)
  } catch {
    return null
  }
  if (parsed.protocol !== "https:") return null
  if (parsed.hostname !== "giphy.com" && !parsed.hostname.endsWith(".giphy.com")) return null

  const dims = queryIndex >= 0 ? parseGiphyDimensions(body.slice(queryIndex + 1)) : undefined
  return dims ? { giphyUrl, ...dims } : { giphyUrl }
}

export type MentionPointerType = "user" | "persona" | "bot" | "broadcast"

export interface MentionHrefPointer {
  kind: "mention"
  mentionType: MentionPointerType
  id: string
}

export interface ChannelHrefPointer {
  kind: "channel"
  id: string
}

export type ActorHrefPointer = MentionHrefPointer | ChannelHrefPointer

export function parseMentionPointerHref(href: string): ActorHrefPointer | null {
  if (href.startsWith("channel:")) {
    const id = href.slice("channel:".length)
    return isResolvedChannelLinkId(id) ? { kind: "channel", id } : null
  }
  if (href === MENTION_BROADCAST_HERE || href === MENTION_BROADCAST_CHANNEL) {
    return { kind: "mention", mentionType: "broadcast", id: href }
  }
  for (const scheme of MENTION_ACTOR_TYPES) {
    const prefix = `${scheme}:`
    if (href.startsWith(prefix)) {
      const id = href.slice(prefix.length)
      return actorTypeFromMentionId(id) === scheme ? { kind: "mention", mentionType: scheme, id } : null
    }
  }
  return null
}

function isPositiveInt(value: number | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
}

function parseGiphyDimensions(query: string): { width: number; height: number } | undefined {
  const params = new URLSearchParams(query)
  const width = Number(params.get("w"))
  const height = Number(params.get("h"))
  if (!isPositiveInt(width) || !isPositiveInt(height)) return undefined
  return { width, height }
}
