import { collectDocEmbeds, collectGiphyEmbeds, collectLinkUrls } from "@threahq/prosemirror"
import {
  markdownLines,
  BLOCKED_HOSTNAMES,
  BLOCKED_IP_PATTERNS,
  categoryFromMime,
  parseGitHubPullRequestUrl,
  streamContextItemKey,
  TRACKING_PARAMS,
  type AttachmentSummary,
  type CapturedMemoSummary,
  type ContextCategory,
  type DocCreatedEventPayload,
  type DocMovedEventPayload,
  type JSONContent,
  type StreamContextItemDetail,
  type StreamContextRefKind,
} from "@threahq/types"
import { stripMarkdownToInline } from "@/lib/markdown"
import type { CachedEvent, CachedStreamContextItem } from "@/db"

const MAX_URL_LENGTH = 2000
const SNIPPET_MAX = 120

interface MessageEventPayload {
  messageId?: string
  contentMarkdown?: string
  contentJson?: JSONContent
  attachments?: AttachmentSummary[]
}

interface MemosCapturedPayload {
  memos?: CapturedMemoSummary[]
}

export interface ContextRowsContext {
  workspaceId: string
  streamId: string
  rootStreamId: string
}

function snippetOf(markdown: string | undefined): string {
  if (!markdown) return ""
  const firstLine = markdownLines(markdown).find((line) => line.trim().length > 0) ?? ""
  const inline = stripMarkdownToInline(firstLine).trim()
  return inline.length > SNIPPET_MAX ? `${inline.slice(0, SNIPPET_MAX)}…` : inline
}

export function contextItemsFromEvent(
  event: CachedEvent,
  ctx: ContextRowsContext,
  sourceMessages?: ReadonlyMap<string, CachedEvent>
): CachedStreamContextItem[] {
  if (event.eventType === "memos:captured") return memoRows(event, ctx, sourceMessages)
  if (event.eventType === "doc:created") return hostedDocRows(event, ctx)
  if (event.eventType === "doc:moved") {
    return (event.payload as DocMovedEventPayload | undefined)?.toStreamId === ctx.streamId
      ? hostedDocRows(event, ctx)
      : []
  }
  if (event.eventType !== "message_created") return []

  const payload = event.payload as MessageEventPayload
  const messageId = payload.messageId
  if (!messageId) return []

  const rows: CachedStreamContextItem[] = []
  const seen = new Set<string>()
  const snippet = snippetOf(payload.contentMarkdown)

  const push = (
    category: ContextCategory,
    refKind: StreamContextRefKind,
    refId: string,
    detail: StreamContextItemDetail
  ): void => {
    const dedupe = `${category}:${refId}`
    if (seen.has(dedupe)) return
    seen.add(dedupe)
    rows.push(
      buildRow(ctx, {
        category,
        refKind,
        refId,
        sourceMessageId: messageId,
        authorId: event.actorId,
        occurredAt: event.createdAt,
        sequence: event.sequence,
        snippet,
        detail,
      })
    )
  }

  const contentJson = payload.contentJson
  if (contentJson) {
    const seenNormalized = new Set<string>()
    for (const url of collectLinkUrls(contentJson)) {
      if (url.length > MAX_URL_LENGTH) continue
      if (!/^https?:\/\//i.test(url)) continue
      if (isLocalBlockedHost(url)) continue
      const normalized = localNormalizedUrl(url)
      if (seenNormalized.has(normalized)) continue
      seenNormalized.add(normalized)
      const pullRequest = parseGitHubPullRequestUrl(url)
      if (pullRequest) {
        push("pull_request", "url", pullRequest.url, { ...pullRequest, title: null, state: null, previewStatus: null })
        continue
      }
      push("link", "url", url, emptyLinkDetail(url))
    }
  }

  for (const attachment of payload.attachments ?? []) {
    const mimeCategory = categoryFromMime(attachment.mimeType)
    if (mimeCategory === "image" || mimeCategory === "video") {
      const imageKind = attachment.mimeType.toLowerCase() === "image/gif" ? "gif" : "image"
      const mediaKind = mimeCategory === "video" ? "video" : imageKind
      push("media", "attachment", attachment.id, {
        attachmentId: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        width: attachment.width ?? null,
        height: attachment.height ?? null,
        mediaKind,
        giphyUrl: null,
        giphyTitle: null,
      })
    } else {
      push("file", "attachment", attachment.id, {
        attachmentId: attachment.id,
        filename: attachment.filename,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
        width: null,
        height: null,
        mediaKind: null,
        giphyUrl: null,
        giphyTitle: null,
      })
    }
  }

  for (const embed of contentJson ? collectGiphyEmbeds(contentJson) : []) {
    push("media", "giphy", embed.giphyUrl, {
      attachmentId: null,
      filename: null,
      mimeType: null,
      sizeBytes: null,
      width: embed.width ?? null,
      height: embed.height ?? null,
      mediaKind: "gif",
      giphyUrl: embed.giphyUrl,
      giphyTitle: embed.title ?? null,
    })
  }

  for (const embed of contentJson ? collectDocEmbeds(contentJson) : []) {
    push("doc", "doc", embed.docId, { title: embed.title || null })
  }

  return rows
}

function hostedDocRows(event: CachedEvent, ctx: ContextRowsContext): CachedStreamContextItem[] {
  const docId = (event.payload as DocCreatedEventPayload | undefined)?.docId
  if (!docId) return []
  return [
    buildRow(ctx, {
      category: "doc",
      refKind: "doc",
      refId: docId,
      sourceMessageId: null,
      anchorEventId: event.id,
      authorId: event.actorId,
      occurredAt: event.createdAt,
      sequence: event.sequence,
      snippet: "",
      detail: { title: null },
    }),
  ]
}

function memoRows(
  event: CachedEvent,
  ctx: ContextRowsContext,
  sourceMessages?: ReadonlyMap<string, CachedEvent>
): CachedStreamContextItem[] {
  const payload = event.payload as MemosCapturedPayload
  const seen = new Set<string>()
  const rows: CachedStreamContextItem[] = []
  for (const memo of payload?.memos ?? []) {
    if (seen.has(memo.memoId)) continue
    seen.add(memo.memoId)
    const resolved = memo.sourceMessageIds
      .map((id) => sourceMessages?.get(id))
      .filter((source): source is CachedEvent => source !== undefined)
    if (resolved.length !== memo.sourceMessageIds.length || resolved.length === 0) continue
    const latest = resolved.reduce((a, b) => (b.createdAt > a.createdAt ? b : a))
    const firstMessageId = (resolved[0].payload as { messageId?: string })?.messageId ?? null
    rows.push(
      buildRow(ctx, {
        category: "memo",
        refKind: "memo",
        refId: memo.memoId,
        sourceMessageId: firstMessageId,
        authorId: latest.actorId,
        occurredAt: latest.createdAt,
        sequence: latest.sequence,
        snippet: snippetOf(memo.title),
        detail: { title: memo.title, knowledgeType: memo.knowledgeType },
      })
    )
  }
  return rows
}

function isLocalBlockedHost(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase()
    if (BLOCKED_HOSTNAMES.has(host)) return true
    if (host.endsWith(".localhost") || host.endsWith(".local")) return true
    return BLOCKED_IP_PATTERNS.some((pattern) => pattern.test(host))
  } catch {
    return true
  }
}

function localNormalizedUrl(raw: string): string {
  try {
    const url = new URL(raw)
    url.hostname = url.hostname.toLowerCase()
    for (const param of TRACKING_PARAMS) url.searchParams.delete(param)
    url.searchParams.sort()
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) url.pathname = url.pathname.slice(0, -1)
    if ((url.protocol === "https:" && url.port === "443") || (url.protocol === "http:" && url.port === "80")) {
      url.port = ""
    }
    url.hash = ""
    return url.toString()
  } catch {
    return raw.toLowerCase()
  }
}

function emptyLinkDetail(url: string): StreamContextItemDetail {
  return {
    url,
    title: null,
    description: null,
    siteName: null,
    faviconUrl: null,
    imageUrl: null,
    previewType: null,
    contentType: null,
    previewStatus: null,
  }
}

function buildRow(
  ctx: ContextRowsContext,
  input: {
    category: ContextCategory
    refKind: StreamContextRefKind
    refId: string
    sourceMessageId: string | null
    anchorEventId?: string
    authorId: string | null
    occurredAt: string
    sequence: string | null
    snippet: string
    detail: StreamContextItemDetail
  }
): CachedStreamContextItem {
  return {
    anchorEventId: input.anchorEventId ?? null,
    key: streamContextItemKey({
      category: input.category,
      refId: input.refId,
      sourceMessageId: input.sourceMessageId,
    }),
    category: input.category,
    refKind: input.refKind,
    refId: input.refId,
    groupKey: input.refId,
    groupRef: `${input.category}:${input.refId}`,
    streamId: ctx.streamId,
    rootStreamId: ctx.rootStreamId,
    workspaceId: ctx.workspaceId,
    sourceMessageId: input.sourceMessageId,
    authorId: input.authorId,
    occurredAt: input.occurredAt,
    sequence: input.sequence,
    snippet: input.snippet,
    occurrenceCount: 1,
    detail: input.detail,
    _cachedAt: Date.now(),
  }
}
