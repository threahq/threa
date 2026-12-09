import { collectDocEmbedIds, collectGiphyEmbeds } from "@threahq/prosemirror"
import {
  categoryFromMime,
  parseGitHubPullRequestUrl,
  markdownLines,
  stripMarkdownToInline,
  type AttachmentSummary,
  type JSONContent,
} from "@threahq/types"
import { streamContextItemId } from "../../lib/id"
import { extractUrls, normalizeUrl, getAppOrigins } from "../link-previews"
import type { ContextCategory, StreamContextRefKind, NewStreamContextItem } from "./types"

const MAX_URL_LENGTH = 2000
const SNIPPET_MAX_LENGTH = 120

export interface ContextRowsForMessageParams {
  workspaceId: string
  streamId: string
  rootStreamId: string
  messageId: string
  authorId: string | null
  occurredAt: Date
  sequence: bigint | null
  contentJson: JSONContent
  contentMarkdown: string
  attachments: Pick<AttachmentSummary, "id" | "mimeType">[]
}

export function contextSnippet(contentMarkdown: string): string {
  const firstLine = stripMarkdownToInline(markdownLines(contentMarkdown).find((line) => line.trim().length > 0) ?? "")
  const chars = Array.from(firstLine.trim())
  return chars.length > SNIPPET_MAX_LENGTH ? `${chars.slice(0, SNIPPET_MAX_LENGTH).join("")}…` : chars.join("")
}

export function contextRowsForMessage(params: ContextRowsForMessageParams): NewStreamContextItem[] {
  const snippet = contextSnippet(params.contentMarkdown)
  const rows: NewStreamContextItem[] = []
  const seen = new Set<string>()

  const push = (
    category: ContextCategory,
    refKind: StreamContextRefKind,
    refId: string,
    groupKey: string,
    detail: Record<string, unknown>
  ): void => {
    const key = `${category}:${refId}`
    if (seen.has(key)) return
    seen.add(key)
    rows.push({
      id: streamContextItemId(),
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      rootStreamId: params.rootStreamId,
      category,
      refKind,
      refId,
      groupKey,
      sourceMessageId: params.messageId,
      authorId: params.authorId,
      occurredAt: params.occurredAt,
      sequence: params.sequence,
      snippet,
      detail,
    })
  }

  for (const href of extractUrls(params.contentJson, getAppOrigins())) {
    if (href.length > MAX_URL_LENGTH) continue
    const pullRequest = parseGitHubPullRequestUrl(href)
    if (pullRequest) {
      push("pull_request", "url", pullRequest.url, pullRequest.url, { ...pullRequest })
      continue
    }
    push("link", "url", href, normalizeUrl(href), { url: href })
  }

  for (const embed of collectGiphyEmbeds(params.contentJson)) {
    push("media", "giphy", embed.giphyUrl, embed.giphyUrl, {
      giphyUrl: embed.giphyUrl,
      title: embed.title,
      width: embed.width,
      height: embed.height,
    })
  }
  for (const docId of collectDocEmbedIds(params.contentJson)) {
    push("doc", "doc", docId, docId, {})
  }

  for (const attachment of params.attachments) {
    const mimeCategory = categoryFromMime(attachment.mimeType)
    if (mimeCategory === "image" || mimeCategory === "video") {
      const imageKind = attachment.mimeType.toLowerCase() === "image/gif" ? "gif" : "image"
      const mediaKind = mimeCategory === "video" ? "video" : imageKind
      push("media", "attachment", attachment.id, attachment.id, { mediaKind })
    } else {
      push("file", "attachment", attachment.id, attachment.id, {})
    }
  }

  return rows
}

interface HostedDocContextRowParams {
  workspaceId: string
  hostStreamId: string
  rootStreamId: string
  docId: string
  createdEvent: { id: string; actorId: string | null; createdAt: Date; sequence: bigint }
}

export function hostedDocContextRow(params: HostedDocContextRowParams): NewStreamContextItem {
  return {
    id: streamContextItemId(),
    workspaceId: params.workspaceId,
    streamId: params.hostStreamId,
    rootStreamId: params.rootStreamId,
    category: "doc",
    refKind: "doc",
    refId: params.docId,
    groupKey: params.docId,
    sourceMessageId: null,
    authorId: params.createdEvent.actorId,
    occurredAt: params.createdEvent.createdAt,
    sequence: params.createdEvent.sequence,
    snippet: "",
    detail: { anchorEventId: params.createdEvent.id },
  }
}
