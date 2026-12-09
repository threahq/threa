import { MemoRepository } from "@threahq/memory"
import type { Pool } from "pg"
import { collectDocEmbedIds, serializeToMarkdown } from "@threahq/prosemirror"
import { AttachmentSafetyStatuses, StreamTypes, type JSONContent } from "@threahq/types"
import { MessageRepository, locateSnippetRange, sliceReferenceContent } from "../../messaging"
import { AttachmentRepository, AttachmentReferenceRepository } from "../../attachments"
import { StreamRepository, scopeReadsDocWithoutGrant } from "../../streams"
import { logger } from "../../../lib/logger"

export type DroppedRefReason =
  | "message-not-found"
  | "stream-mismatch"
  | "stream-out-of-scope"
  | "attachment-not-found"
  | "attachment-out-of-scope"
  | "attachment-not-clean"
  | "memo-not-found"
  | "memo-not-active"
  | "doc-not-found"
  | "doc-out-of-scope"

export interface DroppedRef {
  type: "sharedMessage" | "quoteReply" | "attachmentReference" | "memoEmbed" | "docEmbed"
  reason: DroppedRefReason
  ids: Record<string, string>
}

export interface StripResult {
  contentJson: JSONContent
  contentMarkdown: string
  dropped: DroppedRef[]
}

export interface StripParams {
  pool: Pool
  workspaceId: string
  targetStreamId: string
  accessibleStreamIds: string[]
  contentJson: JSONContent
}

export async function stripInaccessibleAgentRefs(params: StripParams): Promise<StripResult> {
  const { pool, workspaceId, targetStreamId, contentJson } = params
  const accessibleSet = new Set(params.accessibleStreamIds)

  const messageIdsToCheck = new Set<string>()
  const attachmentIdsToCheck = new Set<string>()
  const memoIdsToCheck = new Set<string>()
  walk(contentJson, (node) => {
    if (node.type === "sharedMessage") {
      const id = (node.attrs?.messageId as string | undefined) ?? null
      if (id) messageIdsToCheck.add(id)
    } else if (node.type === "quoteReply") {
      const id = (node.attrs?.messageId as string | undefined) ?? null
      if (id) messageIdsToCheck.add(id)
    } else if (node.type === "attachmentReference") {
      const id = (node.attrs?.id as string | undefined) ?? null
      if (id) attachmentIdsToCheck.add(id)
    } else if (node.type === "memoEmbed") {
      const id = (node.attrs?.memoId as string | undefined) ?? null
      if (id) memoIdsToCheck.add(id)
    }
  })

  const messageMap =
    messageIdsToCheck.size > 0
      ? await MessageRepository.findByIds(pool, workspaceId, [...messageIdsToCheck])
      : new Map()

  const memoMap =
    memoIdsToCheck.size > 0
      ? await MemoRepository.findByIdsInWorkspace(pool, workspaceId, [...memoIdsToCheck])
      : new Map()

  const docEmbedIds = collectDocEmbedIds(contentJson)
  const docs = new Map(
    docEmbedIds.length > 0
      ? (await StreamRepository.findByIds(pool, workspaceId, docEmbedIds))
          .filter((stream) => stream.type === StreamTypes.DOC)
          .map((stream) => [stream.id, stream])
      : []
  )

  const attachments =
    attachmentIdsToCheck.size > 0
      ? await AttachmentRepository.findByIds(pool, workspaceId, [...attachmentIdsToCheck])
      : []
  const attachmentMap = new Map(attachments.map((a) => [a.id, a]))

  const attachmentDecisions: Array<{
    attachId: string
    decision: "ok" | "not-found" | "not-clean" | "out-of-scope"
  }> = []
  await Promise.all(
    [...attachmentIdsToCheck].map(async (attachId) => {
      const a = attachmentMap.get(attachId)
      if (!a) {
        attachmentDecisions.push({ attachId, decision: "not-found" })
        return
      }
      if (a.safetyStatus !== AttachmentSafetyStatuses.CLEAN) {
        attachmentDecisions.push({ attachId, decision: "not-clean" })
        return
      }
      if (a.streamId && accessibleSet.has(a.streamId)) {
        attachmentDecisions.push({ attachId, decision: "ok" })
        return
      }
      const refStreamIds = await AttachmentReferenceRepository.findReferencingStreamIds(pool, workspaceId, attachId)
      attachmentDecisions.push({
        attachId,
        decision: refStreamIds.some((s) => accessibleSet.has(s)) ? "ok" : "out-of-scope",
      })
    })
  )
  const attachmentDecisionMap = new Map(attachmentDecisions.map((d) => [d.attachId, d.decision]))

  const dropped: DroppedRef[] = []
  const widenedQuotes: Array<{ messageId: string; streamId: string }> = []
  const cleanedJson = rewrite(contentJson, {
    onSharedMessage: (node) => {
      const messageId = node.attrs?.messageId as string | undefined
      const streamId = node.attrs?.streamId as string | undefined
      if (!messageId || !streamId) {
        dropped.push({ type: "sharedMessage", reason: "message-not-found", ids: { messageId: messageId ?? "" } })
        return null
      }
      const msg = messageMap.get(messageId)
      if (!msg) {
        dropped.push({ type: "sharedMessage", reason: "message-not-found", ids: { messageId, streamId } })
        return null
      }
      if (msg.streamId !== streamId) {
        dropped.push({ type: "sharedMessage", reason: "stream-mismatch", ids: { messageId, streamId } })
        return null
      }
      if (!accessibleSet.has(streamId)) {
        dropped.push({ type: "sharedMessage", reason: "stream-out-of-scope", ids: { messageId, streamId } })
        return null
      }
      return node
    },
    onQuoteReply: (node) => {
      const messageId = node.attrs?.messageId as string | undefined
      const streamId = (node.attrs?.streamId as string | undefined) ?? ""
      if (!messageId) {
        dropped.push({ type: "quoteReply", reason: "message-not-found", ids: { messageId: "" } })
        return null
      }
      const msg = messageMap.get(messageId)
      if (!msg) {
        dropped.push({ type: "quoteReply", reason: "message-not-found", ids: { messageId, streamId } })
        return null
      }
      if (streamId && streamId !== targetStreamId && msg.streamId !== streamId) {
        dropped.push({ type: "quoteReply", reason: "stream-mismatch", ids: { messageId, streamId } })
        return null
      }
      if (msg.streamId !== targetStreamId && !accessibleSet.has(msg.streamId)) {
        dropped.push({ type: "quoteReply", reason: "stream-out-of-scope", ids: { messageId, streamId } })
        return null
      }
      if (node.attrs?.version != null || node.attrs?.range != null) return node
      if (locateSnippetRange(msg.contentJson, node.attrs?.snippet) !== null) return node
      if (msg.deletedAt) {
        dropped.push({ type: "quoteReply", reason: "message-not-found", ids: { messageId, streamId } })
        return null
      }
      widenedQuotes.push({ messageId, streamId: msg.streamId })
      return {
        ...node,
        attrs: { ...node.attrs, snippet: sliceReferenceContent(msg.contentJson, null).contentMarkdown },
      }
    },
    onAttachmentReference: (node) => {
      const id = node.attrs?.id as string | undefined
      if (!id) {
        dropped.push({ type: "attachmentReference", reason: "attachment-not-found", ids: { id: "" } })
        return null
      }
      const decision = attachmentDecisionMap.get(id) ?? "not-found"
      switch (decision) {
        case "ok":
          return node
        case "not-found":
          dropped.push({ type: "attachmentReference", reason: "attachment-not-found", ids: { id } })
          return null
        case "not-clean":
          dropped.push({ type: "attachmentReference", reason: "attachment-not-clean", ids: { id } })
          return null
        case "out-of-scope":
          dropped.push({ type: "attachmentReference", reason: "attachment-out-of-scope", ids: { id } })
          return null
      }
    },
    onMemoEmbed: (node) => {
      const memoId = node.attrs?.memoId as string | undefined
      if (!memoId) {
        dropped.push({ type: "memoEmbed", reason: "memo-not-found", ids: { memoId: "" } })
        return null
      }
      const memo = memoMap.get(memoId)
      if (!memo) {
        dropped.push({ type: "memoEmbed", reason: "memo-not-found", ids: { memoId } })
        return null
      }
      if (memo.status !== "active") {
        dropped.push({ type: "memoEmbed", reason: "memo-not-active", ids: { memoId } })
        return null
      }
      return node
    },
    onDocEmbed: (node) => {
      const docId = (node.attrs?.docId as string | undefined) ?? ""
      const doc = docs.get(docId)
      if (!doc) {
        dropped.push({ type: "docEmbed", reason: "doc-not-found", ids: { docId } })
        return null
      }
      if (scopeReadsDocWithoutGrant(accessibleSet, doc)) return node
      dropped.push({ type: "docEmbed", reason: "doc-out-of-scope", ids: { docId } })
      return null
    },
  })

  if (dropped.length > 0) {
    logger.warn(
      { workspaceId, targetStreamId, droppedCount: dropped.length, dropped },
      "Stripped inaccessible refs from agent message"
    )
  }

  if (widenedQuotes.length > 0) {
    logger.warn(
      { workspaceId, targetStreamId, widenedCount: widenedQuotes.length, widenedQuotes },
      "Widened unlocatable agent quotes to the whole source message"
    )
  }

  const contentMarkdown = serializeToMarkdown(cleanedJson)

  return { contentJson: cleanedJson, contentMarkdown, dropped }
}

function walk(node: JSONContent, visit: (node: JSONContent) => void): void {
  visit(node)
  if (node.content) {
    for (const child of node.content) {
      walk(child, visit)
    }
  }
}

interface RewriteHandlers {
  onSharedMessage: (node: JSONContent) => JSONContent | null
  onQuoteReply: (node: JSONContent) => JSONContent | null
  onAttachmentReference: (node: JSONContent) => JSONContent | null
  onMemoEmbed: (node: JSONContent) => JSONContent | null
  onDocEmbed: (node: JSONContent) => JSONContent | null
}

function rewrite(node: JSONContent, handlers: RewriteHandlers): JSONContent {
  if (node.type === "sharedMessage") {
    const replaced = handlers.onSharedMessage(node)
    return replaced ?? { type: "_dropped" }
  }
  if (node.type === "quoteReply") {
    const replaced = handlers.onQuoteReply(node)
    return replaced ?? { type: "_dropped" }
  }
  if (node.type === "attachmentReference") {
    const replaced = handlers.onAttachmentReference(node)
    return replaced ?? { type: "_dropped" }
  }
  if (node.type === "memoEmbed") {
    const replaced = handlers.onMemoEmbed(node)
    return replaced ?? { type: "_dropped" }
  }
  if (node.type === "docEmbed") {
    const replaced = handlers.onDocEmbed(node)
    return replaced ?? { type: "_dropped" }
  }
  if (!node.content) return node
  const newContent: JSONContent[] = []
  for (const child of node.content) {
    const rewritten = rewrite(child, handlers)
    if (rewritten.type !== "_dropped") {
      newContent.push(rewritten)
    }
  }
  return { ...node, content: newContent }
}
