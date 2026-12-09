import {
  categoryFromMime,
  DELEGATION_STATUSES,
  FOLLOW_UP_STATUSES,
  KNOWLEDGE_TYPES,
  parseGitHubPullRequestUrl,
  type DelegationStatus,
  type FollowUpStatus,
  type KnowledgeType,
} from "@threahq/types"
import type {
  StreamContextAttachmentDetail,
  StreamContextDelegationDetail,
  StreamContextDocDetail,
  StreamContextFollowUpDetail,
  StreamContextLinkDetail,
  StreamContextMemoDetail,
  StreamContextPullRequestDetail,
  StreamContextThreadDetail,
} from "@threahq/types"
import type { CachedStreamContextItem } from "@/db"
import { linkPreviewBadge } from "./derive"
import type { ContextItem } from "./types"

export function contextItemFromCached(row: CachedStreamContextItem): ContextItem | null {
  const base = {
    key: row.key,
    createdAt: row.occurredAt,
    sourceMessageId: row.sourceMessageId ?? row.anchorEventId ?? null,
    snippet: row.snippet,
  }

  switch (row.category) {
    case "pull_request": {
      const detail = row.detail as Partial<StreamContextPullRequestDetail>
      const ref = parseGitHubPullRequestUrl(detail.url ?? row.refId)
      if (!ref) return null
      return {
        ...base,
        category: "pull_request",
        url: ref.url,
        owner: ref.owner,
        repo: ref.repo,
        number: ref.number,
        title: detail.title ?? null,
        state: detail.state ?? null,
        refCount: row.occurrenceCount,
      }
    }
    case "link": {
      const detail = row.detail as Partial<StreamContextLinkDetail>
      if (parseGitHubPullRequestUrl(detail.url ?? row.refId)) return null
      const { previewKind, badge } = linkPreviewBadge({
        previewType: detail.previewType ?? null,
        contentType: detail.contentType ?? null,
      })
      return {
        ...base,
        category: "link",
        url: detail.url ?? row.refId,
        title: detail.title ?? null,
        siteName: detail.siteName ?? null,
        faviconUrl: detail.faviconUrl ?? null,
        imageUrl: detail.imageUrl ?? null,
        previewKind,
        badge,
        refCount: row.occurrenceCount,
      }
    }
    case "media": {
      const detail = row.detail as Partial<StreamContextAttachmentDetail>
      const giphyUrl = detail.giphyUrl ?? (row.refKind === "giphy" ? row.refId : null)
      const attachmentId = detail.attachmentId ?? (row.refKind === "attachment" ? row.refId : null)
      const fallbackKind = giphyUrl ? "gif" : "image"
      const mediaKind =
        detail.mediaKind === "video" || detail.mediaKind === "gif" || detail.mediaKind === "image"
          ? detail.mediaKind
          : fallbackKind
      return {
        ...base,
        category: "media",
        mediaKind,
        attachmentId,
        giphyUrl,
        filename: detail.filename ?? detail.giphyTitle ?? (mediaKind === "gif" ? "GIF" : "Image"),
        ...(detail.sizeBytes != null ? { sizeBytes: detail.sizeBytes } : {}),
        ...(detail.width != null ? { width: detail.width } : {}),
        ...(detail.height != null ? { height: detail.height } : {}),
      }
    }
    case "file": {
      const detail = row.detail as Partial<StreamContextAttachmentDetail>
      const attachmentId = detail.attachmentId ?? (row.refKind === "attachment" ? row.refId : null)
      if (!attachmentId) return null
      const mimeType = detail.mimeType ?? "application/octet-stream"
      return {
        ...base,
        category: "file",
        attachmentId,
        fileCategory: categoryFromMime(mimeType),
        mimeType,
        filename: detail.filename ?? "File",
        sizeBytes: detail.sizeBytes ?? 0,
      }
    }
    case "memo": {
      const detail = row.detail as Partial<StreamContextMemoDetail>
      return {
        ...base,
        category: "memo",
        memoId: row.refId,
        title: detail.title ?? row.snippet ?? "Memory",
        knowledgeType: asKnowledgeType(detail.knowledgeType),
        sourceMessageIds: row.sourceMessageId ? [row.sourceMessageId] : [],
      }
    }
    case "delegation": {
      const detail = row.detail as Partial<StreamContextDelegationDetail>
      return {
        ...base,
        category: "delegation",
        delegationId: row.refId,
        title: detail.title ?? row.snippet ?? "Delegated task",
        status: asDelegationStatus(detail.status),
        claimedByLabel: detail.claimedByLabel ?? null,
        statusNote: detail.statusNote ?? null,
        resultMessageId: detail.resultMessageId ?? null,
      }
    }
    case "follow_up": {
      const detail = row.detail as Partial<StreamContextFollowUpDetail>
      return {
        ...base,
        category: "follow_up",
        followUpId: row.refId,
        note: detail.note ?? row.snippet ?? "Follow-up",
        status: asFollowUpStatus(detail.status),
        scheduledFor: detail.scheduledFor ?? null,
      }
    }
    case "thread": {
      const detail = row.detail as Partial<StreamContextThreadDetail>
      return {
        ...base,
        category: "thread",
        threadId: row.refId,
        snippet: detail.name ?? row.snippet,
        replyCount: detail.replyCount ?? 0,
        lastReplyPreview: null,
      }
    }
    case "doc": {
      const detail = row.detail as Partial<StreamContextDocDetail>
      return {
        ...base,
        category: "doc",
        docId: row.refId,
        title: detail.title ?? null,
        refCount: row.occurrenceCount,
      }
    }
  }
}

function asKnowledgeType(value: string | null | undefined): KnowledgeType {
  return (KNOWLEDGE_TYPES as readonly string[]).includes(value ?? "") ? (value as KnowledgeType) : "context"
}

function asFollowUpStatus(value: string | null | undefined): FollowUpStatus {
  return (FOLLOW_UP_STATUSES as readonly string[]).includes(value ?? "") ? (value as FollowUpStatus) : "pending"
}

function asDelegationStatus(value: string | null | undefined): DelegationStatus {
  return (DELEGATION_STATUSES as readonly string[]).includes(value ?? "") ? (value as DelegationStatus) : "open"
}
