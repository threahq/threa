import { MemoRepository } from "@threahq/memory"
import type { Pool } from "pg"
import { parseMemoHref, parseSharedMessageHref } from "@threahq/prosemirror"
import { AttachmentSafetyStatuses } from "@threahq/types"
import { MessageRepository } from "../messaging"
import { AttachmentRepository, AttachmentReferenceRepository } from "../attachments"
import { logger } from "../../lib/logger"

export type DroppedContextRefReason =
  | "unsupported-scheme"
  | "message-not-found"
  | "stream-mismatch"
  | "stream-out-of-scope"
  | "attachment-not-found"
  | "attachment-not-clean"
  | "attachment-out-of-scope"
  | "memo-not-found"
  | "memo-not-active"

export interface DroppedContextRef {
  ref: string
  reason: DroppedContextRefReason
}

export interface ValidateContextRefsParams {
  pool: Pool
  workspaceId: string
  accessibleStreamIds: string[]
  refs: string[]
}

export interface ValidateContextRefsResult {
  accepted: string[]
  dropped: DroppedContextRef[]
}

type ParsedRef =
  | { kind: "message"; streamId: string; messageId: string }
  | { kind: "memo"; memoId: string }
  | { kind: "attachment"; attachmentId: string }

function parseRef(ref: string): ParsedRef | null {
  const shared = parseSharedMessageHref(ref)
  if (shared) return { kind: "message", streamId: shared.streamId, messageId: shared.messageId }
  const memo = parseMemoHref(ref)
  if (memo) return { kind: "memo", memoId: memo.memoId }
  const attachmentId = parseAttachmentRef(ref)
  if (attachmentId) return { kind: "attachment", attachmentId }
  return null
}

export async function validateDelegationContextRefs(
  params: ValidateContextRefsParams
): Promise<ValidateContextRefsResult> {
  const { pool, workspaceId, refs } = params
  const accessibleSet = new Set(params.accessibleStreamIds)

  const parsed = refs.map((ref) => ({ ref, parsed: parseRef(ref) }))
  const messageIds = new Set<string>()
  const memoIds = new Set<string>()
  const attachmentIds = new Set<string>()
  for (const { parsed: p } of parsed) {
    if (p?.kind === "message") messageIds.add(p.messageId)
    else if (p?.kind === "memo") memoIds.add(p.memoId)
    else if (p?.kind === "attachment") attachmentIds.add(p.attachmentId)
  }

  const [messageMap, memoMap, attachments] = await Promise.all([
    messageIds.size > 0
      ? MessageRepository.findByIds(pool, workspaceId, [...messageIds])
      : new Map<string, { streamId: string }>(),
    memoIds.size > 0
      ? MemoRepository.findByIdsInWorkspace(pool, workspaceId, [...memoIds])
      : new Map<string, { status: string }>(),
    attachmentIds.size > 0 ? AttachmentRepository.findByIds(pool, workspaceId, [...attachmentIds]) : [],
  ])
  const attachmentMap = new Map(attachments.map((a) => [a.id, a]))

  const attachmentReachable = new Map<string, boolean>()
  await Promise.all(
    [...attachmentIds].map(async (id) => {
      const attachment = attachmentMap.get(id)
      if (!attachment) return
      if (attachment.safetyStatus !== AttachmentSafetyStatuses.CLEAN) return
      if (attachment.streamId && accessibleSet.has(attachment.streamId)) {
        attachmentReachable.set(id, true)
        return
      }
      const refStreamIds = await AttachmentReferenceRepository.findReferencingStreamIds(pool, workspaceId, id)
      attachmentReachable.set(
        id,
        refStreamIds.some((s) => accessibleSet.has(s))
      )
    })
  )

  const accepted: string[] = []
  const dropped: DroppedContextRef[] = []
  for (const { ref, parsed: p } of parsed) {
    const reason = classifyParsedRef(p, {
      accessibleSet,
      messageMap,
      memoMap,
      attachmentMap,
      attachmentReachable,
    })
    if (reason === null) accepted.push(ref)
    else dropped.push({ ref, reason })
  }

  if (dropped.length > 0) {
    logger.warn({ workspaceId, dropped }, "Dropped inaccessible context refs from delegation")
  }
  return { accepted, dropped }
}

function classifyParsedRef(
  parsed: ParsedRef | null,
  lookups: {
    accessibleSet: Set<string>
    messageMap: Map<string, { streamId: string }>
    memoMap: Map<string, { status: string }>
    attachmentMap: Map<string, { safetyStatus: string; streamId: string | null }>
    attachmentReachable: Map<string, boolean>
  }
): DroppedContextRefReason | null {
  if (!parsed) return "unsupported-scheme"

  if (parsed.kind === "message") {
    const message = lookups.messageMap.get(parsed.messageId)
    if (!message) return "message-not-found"
    if (message.streamId !== parsed.streamId) return "stream-mismatch"
    if (!lookups.accessibleSet.has(parsed.streamId)) return "stream-out-of-scope"
    return null
  }

  if (parsed.kind === "memo") {
    const memo = lookups.memoMap.get(parsed.memoId)
    if (!memo) return "memo-not-found"
    if (memo.status !== "active") return "memo-not-active"
    return null
  }

  const attachment = lookups.attachmentMap.get(parsed.attachmentId)
  if (!attachment) return "attachment-not-found"
  if (attachment.safetyStatus !== AttachmentSafetyStatuses.CLEAN) return "attachment-not-clean"
  return lookups.attachmentReachable.get(parsed.attachmentId) ? null : "attachment-out-of-scope"
}

function parseAttachmentRef(ref: string): string | null {
  if (!ref.startsWith("attachment:")) return null
  const id = ref.slice("attachment:".length)
  return /^[\w-]+$/.test(id) ? id : null
}
