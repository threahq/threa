import type { Querier } from "../../../db"
import { HttpError } from "../../../lib/errors"
import { sharedMessageId } from "../../../lib/id"
import { OutboxRepository } from "../../../lib/outbox"
import { collectDocEmbedIds } from "@threahq/prosemirror"
import { type JSONContent, ShareFlavors, type ShareFlavor, ShareErrorCodes, StreamTypes } from "@threahq/types"
import { MessageRepository } from "../repository"
import type { CanReadStream, FindStreamForSharing } from "./access-check"
import {
  SharedDocRepository,
  SharedMessageRepository,
  UnsharedReferenceRepository,
  type UnsharedReference,
} from "./repository"
import { E2eStreamsRepository } from "../../e2e-streams"
import {
  StreamRepository,
  findReadersWithoutAccess,
  listAccessibleStreamIds,
  scopeReadsDocWithoutGrant,
} from "../../streams"

interface ShareReference {
  flavor: ShareFlavor
  sourceMessageId: string
  sourceStreamId: string
}

export function collectShareReferences(content: JSONContent, targetStreamId: string): ShareReference[] {
  const found: ShareReference[] = []
  walk(content)
  return found

  function walk(node: JSONContent | undefined): void {
    if (!node) return
    if (node.type === "sharedMessage") {
      const attrs = node.attrs as { messageId?: string; streamId?: string } | undefined
      if (attrs?.messageId && attrs.streamId) {
        found.push({
          flavor: ShareFlavors.POINTER,
          sourceMessageId: attrs.messageId,
          sourceStreamId: attrs.streamId,
        })
      }
    } else if (node.type === "quoteReply") {
      const attrs = node.attrs as { messageId?: string; streamId?: string; private?: boolean } | undefined
      if (attrs?.messageId && attrs.streamId && attrs.streamId !== targetStreamId && !attrs.private) {
        found.push({
          flavor: ShareFlavors.QUOTE,
          sourceMessageId: attrs.messageId,
          sourceStreamId: attrs.streamId,
        })
      }
    }
    if (node.content) {
      for (const child of node.content) {
        walk(child)
      }
    }
  }
}

export function privacyConfirmationRequired(): HttpError {
  return new HttpError("Privacy confirmation required to share this message", {
    status: 409,
    code: ShareErrorCodes.PRIVACY_CONFIRMATION_REQUIRED,
  })
}

export interface ValidateAndRecordSharesParams {
  client: Querier
  workspaceId: string
  targetStreamId: string
  shareMessageId: string
  sharerId: string
  accessibleStreamIds?: string[]
  contentJson: JSONContent
  findStream: FindStreamForSharing
  canReadStream: CanReadStream
  confirmedPrivacyWarning?: boolean
  consentedShareSourceIds?: ReadonlySet<string>
}

export const ShareService = {
  async assertSharesConfirmed(params: {
    contentJson: JSONContent
    targetStreamId: string | null
    consentedShareSourceIds?: ReadonlySet<string>
    confirmedPrivacyWarning?: boolean
    listAudiences: (streamIds: string[]) => Promise<{ streamId: string; count: number }[]>
  }): Promise<string[]> {
    const targetStreamId = params.targetStreamId ?? ""
    const sources = [
      ...collectShareReferences(params.contentJson, targetStreamId).map((ref) => ({
        consentId: ref.sourceMessageId,
        exposureStreamId: ref.sourceStreamId,
      })),
      ...collectDocEmbedIds(params.contentJson).map((docId) => ({ consentId: docId, exposureStreamId: docId })),
    ]
    if (sources.length === 0) return []
    const audiences = await params.listAudiences([...new Set(sources.map((source) => source.exposureStreamId))])
    const exposingStreamIds = new Set(audiences.filter((a) => a.count > 0).map((a) => a.streamId))
    const consented = params.consentedShareSourceIds ?? new Set<string>()
    const exposed = sources
      .filter((source) => exposingStreamIds.has(source.exposureStreamId))
      .map((source) => source.consentId)
    if (!params.confirmedPrivacyWarning && exposed.some((id) => !consented.has(id))) {
      throw privacyConfirmationRequired()
    }
    const stillConsented = sources.map((source) => source.consentId).filter((id) => consented.has(id))
    return [...new Set([...exposed, ...stillConsented])]
  },

  async validateAndRecordShares(params: ValidateAndRecordSharesParams): Promise<void> {
    await recordDocShares(params)

    const references = collectShareReferences(params.contentJson, params.targetStreamId)

    const recordedSourceMessageIds = await SharedMessageRepository.deleteByShareMessageId(
      params.client,
      params.workspaceId,
      params.shareMessageId
    )
    await UnsharedReferenceRepository.deleteByShareMessageId(params.client, params.workspaceId, params.shareMessageId)

    if (references.length === 0) return

    const uniqueSourceMessageIds = [...new Set(references.map((r) => r.sourceMessageId))]
    const uniqueSourceStreamIds = [...new Set(references.map((r) => r.sourceStreamId))]
    const sourceMessagesById = await MessageRepository.findByIds(
      params.client,
      params.workspaceId,
      uniqueSourceMessageIds
    )
    const exposedReaders = await findReadersWithoutAccess(
      params.client,
      params.workspaceId,
      { streamId: params.targetStreamId },
      uniqueSourceStreamIds
    )

    const sourceStreamCache = new Map<string, Awaited<ReturnType<FindStreamForSharing>>>()
    const canReadCache = new Map<string, boolean>()

    for (const ref of references) {
      const sourceMessage = sourceMessagesById.get(ref.sourceMessageId)
      if (!sourceMessage) {
        throw new HttpError("Source message not found", {
          status: 400,
          code: ShareErrorCodes.SOURCE_MESSAGE_NOT_FOUND,
        })
      }
      if (sourceMessage.streamId !== ref.sourceStreamId) {
        throw new HttpError("Source message does not belong to the referenced stream", {
          status: 400,
          code: ShareErrorCodes.SOURCE_STREAM_MISMATCH,
        })
      }

      let sourceStream = sourceStreamCache.get(ref.sourceStreamId)
      if (sourceStream === undefined) {
        sourceStream = await params.findStream(params.client, ref.sourceStreamId)
        sourceStreamCache.set(ref.sourceStreamId, sourceStream)
      }
      if (!sourceStream) {
        throw new HttpError("Source stream not found", {
          status: 400,
          code: ShareErrorCodes.SOURCE_STREAM_NOT_FOUND,
        })
      }
      if (sourceStream.workspaceId !== params.workspaceId) {
        throw new HttpError("Cannot share across workspaces", {
          status: 400,
          code: ShareErrorCodes.CROSS_WORKSPACE_FORBIDDEN,
        })
      }

      if (await E2eStreamsRepository.isE2eStream(params.client, params.workspaceId, ref.sourceStreamId)) {
        throw new HttpError("Cannot share messages from end-to-end encrypted streams", {
          status: 400,
          code: ShareErrorCodes.E2E_SHARING_NOT_ALLOWED,
        })
      }

      let canRead = canReadCache.get(ref.sourceStreamId)
      if (canRead === undefined) {
        if (params.accessibleStreamIds) {
          canRead = params.accessibleStreamIds.includes(ref.sourceStreamId)
        } else {
          canRead = await params.canReadStream(params.client, params.workspaceId, ref.sourceStreamId, params.sharerId)
        }
        canReadCache.set(ref.sourceStreamId, canRead)
      }
      const outcome = shareOutcome(params, {
        consentId: ref.sourceMessageId,
        canRead,
        exposes: (exposedReaders.get(ref.sourceStreamId)?.count ?? 0) > 0,
        alreadyRecorded: recordedSourceMessageIds.has(ref.sourceMessageId),
        forbiddenMessage: "You don't have access to the source message",
      })
      if (outcome === "skip") {
        await UnsharedReferenceRepository.insert(params.client, {
          workspaceId: params.workspaceId,
          shareMessageId: params.shareMessageId,
          sourceMessageId: ref.sourceMessageId,
          sourceStreamId: ref.sourceStreamId,
          flavor: ref.flavor,
          createdBy: params.sharerId,
        })
        continue
      }

      await SharedMessageRepository.insert(params.client, {
        id: sharedMessageId(),
        workspaceId: params.workspaceId,
        shareMessageId: params.shareMessageId,
        sourceMessageId: ref.sourceMessageId,
        sourceStreamId: ref.sourceStreamId,
        targetStreamId: params.targetStreamId,
        flavor: ref.flavor,
        createdBy: params.sharerId,
      })
    }
  },

  async listUnsharedReferences(
    db: Querier,
    workspaceId: string,
    userId: string
  ): Promise<(UnsharedReference & { streamId: string })[]> {
    const rows = await UnsharedReferenceRepository.listByCreator(db, workspaceId, userId)
    const rowsByStream = new Map<string, (UnsharedReference & { streamId: string })[]>()
    for (const row of await shareableUnsharedReferences(db, workspaceId, userId, rows)) {
      rowsByStream.set(row.streamId, [...(rowsByStream.get(row.streamId) ?? []), row])
    }
    const exposing = await Promise.all(
      [...rowsByStream].map(async ([streamId, inStream]) => {
        const readers = await findReadersWithoutAccess(db, workspaceId, { streamId }, [
          ...new Set(inStream.map((row) => row.sourceStreamId)),
        ])
        return inStream.filter((row) => (readers.get(row.sourceStreamId)?.count ?? 0) > 0)
      })
    )
    return exposing.flat()
  },

  async grantUnsharedReferences(params: {
    client: Querier
    workspaceId: string
    shareMessageId: string
    userId: string
  }): Promise<string[]> {
    const rows = await UnsharedReferenceRepository.listByShareMessageId(
      params.client,
      params.workspaceId,
      params.shareMessageId
    )
    const shareable = await shareableUnsharedReferences(params.client, params.workspaceId, params.userId, rows)
    for (const ref of shareable) {
      await SharedMessageRepository.insert(params.client, {
        id: sharedMessageId(),
        workspaceId: params.workspaceId,
        shareMessageId: ref.shareMessageId,
        sourceMessageId: ref.sourceMessageId,
        sourceStreamId: ref.sourceStreamId,
        targetStreamId: ref.streamId,
        flavor: ref.flavor,
        createdBy: params.userId,
      })
    }
    const granted = shareable.map((ref) => ref.sourceMessageId)
    await UnsharedReferenceRepository.deleteBySourceMessageIds(
      params.client,
      params.workspaceId,
      params.shareMessageId,
      granted
    )
    return granted
  },
}

function shareOutcome(
  params: ValidateAndRecordSharesParams,
  source: { consentId: string; canRead: boolean; exposes: boolean; alreadyRecorded: boolean; forbiddenMessage: string }
): "grant" | "skip" {
  const consented =
    params.confirmedPrivacyWarning || source.alreadyRecorded || params.consentedShareSourceIds?.has(source.consentId)
  if (source.canRead && (!source.exposes || consented)) return "grant"
  if (params.consentedShareSourceIds) return "skip"
  if (!source.canRead) {
    throw new HttpError(source.forbiddenMessage, { status: 403, code: ShareErrorCodes.SOURCE_FORBIDDEN })
  }
  throw privacyConfirmationRequired()
}

async function recordDocShares(params: ValidateAndRecordSharesParams): Promise<void> {
  const previouslyGranted = await SharedDocRepository.deleteByShareMessageId(
    params.client,
    params.workspaceId,
    params.shareMessageId
  )
  const granted = await grantDocShares(params, previouslyGranted)
  const revoked = [...previouslyGranted].filter((docId) => !granted.includes(docId))
  if (revoked.length > 0) {
    await OutboxRepository.insert(params.client, "access:narrowed", {
      workspaceId: params.workspaceId,
      docIds: revoked,
    })
  }
}

async function grantDocShares(
  params: ValidateAndRecordSharesParams,
  previouslyGranted: Set<string>
): Promise<string[]> {
  const chipDocIds = collectDocEmbedIds(params.contentJson)
  if (chipDocIds.length === 0) return []

  const docs = await StreamRepository.findByIds(params.client, params.workspaceId, chipDocIds)
  const docIdsFound = new Set(docs.filter((doc) => doc.type === StreamTypes.DOC).map((doc) => doc.id))
  if (!params.consentedShareSourceIds && chipDocIds.some((docId) => !docIdsFound.has(docId))) {
    throw new HttpError("Doc not found", { status: 400, code: ShareErrorCodes.SOURCE_STREAM_NOT_FOUND })
  }
  const docIds = chipDocIds.filter((docId) => docIdsFound.has(docId))
  if (docIds.length === 0) return []
  const scope = params.accessibleStreamIds ? new Set(params.accessibleStreamIds) : null
  const readable = scope
    ? new Set(docs.filter((doc) => scopeReadsDocWithoutGrant(scope, doc)).map((doc) => doc.id))
    : await listAccessibleStreamIds(params.client, params.workspaceId, params.sharerId, docIds, { docGrants: false })

  const exposedReaders = await findReadersWithoutAccess(
    params.client,
    params.workspaceId,
    { streamId: params.targetStreamId },
    docIds
  )

  const granted: string[] = []
  for (const docId of docIds) {
    const outcome = shareOutcome(params, {
      consentId: docId,
      canRead: readable.has(docId),
      exposes: (exposedReaders.get(docId)?.count ?? 0) > 0,
      alreadyRecorded: previouslyGranted.has(docId),
      forbiddenMessage: "You don't have access to the doc",
    })
    if (outcome === "grant") granted.push(docId)
  }

  await SharedDocRepository.insertMany(params.client, {
    workspaceId: params.workspaceId,
    shareMessageId: params.shareMessageId,
    createdBy: params.sharerId,
    docIds: granted,
  })
  return granted
}

async function shareableUnsharedReferences(
  db: Querier,
  workspaceId: string,
  userId: string,
  rows: UnsharedReference[]
): Promise<(UnsharedReference & { streamId: string })[]> {
  if (rows.length === 0) return []
  const messages = await MessageRepository.findByIds(db, workspaceId, [
    ...new Set(rows.flatMap((row) => [row.shareMessageId, row.sourceMessageId])),
  ])
  const streamIds = new Set(rows.map((row) => row.sourceStreamId))
  for (const message of messages.values()) streamIds.add(message.streamId)
  const readable = await listAccessibleStreamIds(db, workspaceId, userId, [...streamIds])
  return rows.flatMap((row) => {
    const message = messages.get(row.shareMessageId)
    const source = messages.get(row.sourceMessageId)
    if (!message || message.deletedAt || !source || source.deletedAt) return []
    if (source.streamId !== row.sourceStreamId) return []
    if (!readable.has(row.sourceStreamId) || !readable.has(message.streamId)) return []
    return [{ ...row, streamId: message.streamId }]
  })
}
