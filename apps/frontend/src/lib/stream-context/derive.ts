import {
  categoryFromMime,
  CONTEXT_CATEGORIES,
  isInAppLinkContentType,
  parseGitHubPullRequestUrl,
  type GitHubPreview,
  type GitHubPrPreviewData,
  type AttachmentSummary,
  type CapturedMemoSummary,
  type ContextCategory,
  type JSONContent,
  type LinkPreviewSummary,
  type ThreadSummary,
} from "@threahq/types"
import { collectDocEmbeds, collectGiphyEmbeds, collectLinkUrls } from "@threahq/prosemirror"
import { stripMarkdownToInline } from "@/lib/markdown"
import type { CachedEvent } from "@/db"
import {
  type ContextItem,
  type DerivedStreamContext,
  type DocContextItem,
  type LinkContextItem,
  type PullRequestContextItem,
} from "./types"

interface MessageEventPayload {
  messageId: string
  contentMarkdown?: string
  contentJson?: JSONContent
  attachments?: AttachmentSummary[]
  linkPreviews?: LinkPreviewSummary[]
  replyCount?: number
  threadId?: string
  threadSummary?: ThreadSummary
}

interface MemosCapturedPayload {
  memos?: CapturedMemoSummary[]
}

const SNIPPET_MAX = 120

function firstLine(markdown: string | undefined): string {
  if (!markdown) return ""
  const inline = stripMarkdownToInline(markdown)
  return inline.length > SNIPPET_MAX ? inline.slice(0, SNIPPET_MAX) + "…" : inline
}

function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw)
    u.hostname = u.hostname.toLowerCase()
    u.hash = ""
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.slice(0, -1)
    }
    return u.toString()
  } catch {
    return raw.trim().toLowerCase()
  }
}

const GITHUB_BADGES: Record<string, string> = {
  github_pr: "PR",
  github_issue: "Issue",
  github_commit: "Commit",
  github_diff: "Diff",
  github_file: "File",
}
const LINEAR_BADGES: Record<string, string> = {
  linear_project: "Project",
  linear_document: "Doc",
}
const IN_APP_BADGES: Record<string, string> = {
  message_link: "Message",
  stream_link: "Stream",
  memo_link: "Memory",
  conversation_link: "Conversation",
  delegation_link: "Delegation",
}

export function linkPreviewBadge(
  preview:
    | {
        previewType?: LinkPreviewSummary["previewType"] | null
        contentType?: LinkPreviewSummary["contentType"] | null
      }
    | null
    | undefined
): {
  previewKind: LinkContextItem["previewKind"]
  badge: string | null
} {
  if (!preview) return { previewKind: "generic", badge: null }
  if (preview.contentType && isInAppLinkContentType(preview.contentType)) {
    return { previewKind: "in-app", badge: IN_APP_BADGES[preview.contentType] ?? "Threa" }
  }
  const previewType = preview.previewType
  if (!previewType) return { previewKind: "generic", badge: null }
  if (previewType.startsWith("github_")) {
    return { previewKind: "github", badge: GITHUB_BADGES[previewType] ?? "GitHub" }
  }
  if (previewType.startsWith("linear_")) {
    return { previewKind: "linear", badge: LINEAR_BADGES[previewType] ?? "Linear" }
  }
  return { previewKind: "generic", badge: null }
}

export function deriveStreamContext(events: readonly CachedEvent[] | undefined): DerivedStreamContext {
  const links = new Map<string, LinkContextItem>()
  const pullRequests = new Map<string, PullRequestContextItem>()
  const media = new Map<string, ContextItem>()
  const files = new Map<string, ContextItem>()
  const memos = new Map<string, ContextItem>()
  const threads = new Map<string, ContextItem>()
  const docs = new Map<string, DocContextItem>()

  const ordered = events ? [...events].reverse() : []

  for (const event of ordered) {
    const createdAt = event.createdAt

    if (event.eventType === "memos:captured") {
      const payload = event.payload as MemosCapturedPayload
      for (const memo of payload?.memos ?? []) {
        if (memos.has(memo.memoId)) continue
        memos.set(memo.memoId, {
          key: `memo:${memo.memoId}`,
          category: "memo",
          createdAt,
          sourceMessageId: memo.sourceMessageIds[0] ?? null,
          snippet: "",
          memoId: memo.memoId,
          title: memo.title,
          knowledgeType: memo.knowledgeType,
          sourceMessageIds: memo.sourceMessageIds,
        })
      }
      continue
    }

    if (event.eventType !== "message_created") continue

    const payload = event.payload as MessageEventPayload
    const messageId = payload.messageId
    const snippet = firstLine(payload.contentMarkdown)

    const previewsByUrl = new Map<string, LinkPreviewSummary>()
    for (const preview of payload.linkPreviews ?? []) {
      if (!/^https?:\/\//i.test(preview.url)) continue
      const norm = normalizeUrl(preview.url)
      if (!previewsByUrl.has(norm)) previewsByUrl.set(norm, preview)
    }

    const seenInMessage = new Set<string>()
    const addPullRequest = (url: string, preview: LinkPreviewSummary | undefined) => {
      const ref = parseGitHubPullRequestUrl(url)
      if (!ref) return false
      if (seenInMessage.has(ref.url)) return true
      seenInMessage.add(ref.url)
      const existing = pullRequests.get(ref.url)
      if (existing) {
        existing.refCount += 1
        return true
      }
      const prPreview = [preview, previewsByUrl.get(normalizeUrl(ref.url))].find(
        (candidate) => candidate?.previewType === "github_pr"
      )
      const data = (prPreview?.previewData as GitHubPreview | undefined)?.data as GitHubPrPreviewData | undefined
      pullRequests.set(ref.url, {
        key: `pull_request:${ref.url}`,
        category: "pull_request",
        createdAt,
        sourceMessageId: messageId,
        snippet,
        url: ref.url,
        owner: ref.owner,
        repo: ref.repo,
        number: ref.number,
        title: data?.title ?? null,
        state: data?.state ?? null,
        refCount: 1,
      })
      return true
    }
    const addLink = (url: string, preview?: LinkPreviewSummary) => {
      if (addPullRequest(url, preview)) return
      const norm = normalizeUrl(url)
      if (seenInMessage.has(norm)) return
      seenInMessage.add(norm)
      const existing = links.get(norm)
      if (existing) {
        existing.refCount += 1
        return
      }
      const { previewKind, badge } = linkPreviewBadge(preview)
      links.set(norm, {
        key: `link:${norm}`,
        category: "link",
        createdAt,
        sourceMessageId: messageId,
        snippet,
        url,
        title: preview?.title ?? null,
        siteName: preview?.siteName ?? null,
        faviconUrl: preview?.faviconUrl ?? null,
        imageUrl: preview?.imageUrl ?? null,
        previewKind,
        badge,
        refCount: 1,
      })
    }

    const contentJson = payload.contentJson
    if (contentJson) {
      for (const url of collectLinkUrls(contentJson)) {
        addLink(url, previewsByUrl.get(normalizeUrl(url)))
      }
    } else {
      for (const preview of previewsByUrl.values()) {
        addLink(preview.url, preview)
      }
    }

    for (const attachment of payload.attachments ?? []) {
      const category = categoryFromMime(attachment.mimeType)
      const isVideo = category === "video"
      const isImage = category === "image"
      if (isImage || isVideo) {
        if (media.has(attachment.id)) continue
        const isGif = attachment.mimeType.toLowerCase() === "image/gif"
        let mediaKind: "image" | "gif" | "video" = "image"
        if (isVideo) mediaKind = "video"
        else if (isGif) mediaKind = "gif"
        media.set(attachment.id, {
          key: `media:${attachment.id}`,
          category: "media",
          createdAt,
          sourceMessageId: messageId,
          snippet,
          mediaKind,
          attachmentId: attachment.id,
          giphyUrl: null,
          filename: attachment.filename,
          sizeBytes: attachment.sizeBytes,
          width: attachment.width,
          height: attachment.height,
        })
      } else {
        if (files.has(attachment.id)) continue
        files.set(attachment.id, {
          key: `file:${attachment.id}`,
          category: "file",
          createdAt,
          sourceMessageId: messageId,
          snippet,
          attachmentId: attachment.id,
          fileCategory: category,
          mimeType: attachment.mimeType,
          filename: attachment.filename,
          sizeBytes: attachment.sizeBytes,
        })
      }
    }

    for (const ref of contentJson ? collectGiphyEmbeds(contentJson) : []) {
      if (media.has(ref.giphyUrl)) continue
      media.set(ref.giphyUrl, {
        key: `media:${ref.giphyUrl}`,
        category: "media",
        createdAt,
        sourceMessageId: messageId,
        snippet,
        mediaKind: "gif",
        attachmentId: null,
        giphyUrl: ref.giphyUrl,
        filename: ref.title || "GIF",
        width: ref.width,
        height: ref.height,
      })
    }

    for (const { docId, title } of contentJson ? collectDocEmbeds(contentJson) : []) {
      const existing = docs.get(docId)
      if (existing) {
        existing.refCount += 1
        continue
      }
      docs.set(docId, {
        key: `doc:${docId}`,
        category: "doc",
        createdAt,
        sourceMessageId: messageId,
        snippet,
        docId,
        title: title || null,
        refCount: 1,
      })
    }

    if (payload.threadId && (payload.replyCount ?? 0) > 0) {
      if (!threads.has(payload.threadId)) {
        const summary = payload.threadSummary
        threads.set(payload.threadId, {
          key: `thread:${payload.threadId}`,
          category: "thread",
          createdAt: summary?.lastReplyAt ?? createdAt,
          sourceMessageId: messageId,
          snippet: snippet || "Thread",
          threadId: payload.threadId,
          replyCount: payload.replyCount ?? 0,
          lastReplyPreview: summary?.latestReply ? firstLine(summary.latestReply.contentMarkdown) : null,
        })
      }
    }
  }

  const items = [
    ...pullRequests.values(),
    ...links.values(),
    ...media.values(),
    ...files.values(),
    ...memos.values(),
    ...threads.values(),
    ...docs.values(),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const counts = Object.fromEntries(CONTEXT_CATEGORIES.map((c) => [c, 0])) as Record<ContextCategory, number>
  for (const item of items) counts[item.category] += 1

  return { items, counts, total: items.length }
}
