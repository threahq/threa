import type { Querier } from "../../../db"
import {
  type AttachmentSummary,
  type ContentRange,
  type JSONContent,
  type SharedMessageRef,
  type SharedSourceStreamKind,
  type StreamType,
  type Visibility,
  StreamTypes,
  sharedMessageSlotKey,
} from "@threahq/types"
import { MessageRepository, type Message } from "../repository"
import { MessageVersionRepository, messageVersionKey, type MessageVersionKey } from "../version-repository"
import { sliceReferenceContent } from "../references/slice"
import { resolveActorNames } from "../../agents"
import { listAccessibleStreamIds, listRoomReadableStreamIds, StreamRepository, type Stream } from "../../streams"
import { AttachmentRepository, toAttachmentSummary, fetchUploadStatuses } from "../../attachments"

import { SharedMessageRepository } from "./repository"

export const MAX_HYDRATION_DEPTH = 3

export type HydratedSharedMessage =
  | {
      type: "sharedMessage"
      state: "ok"
      messageId: string
      streamId: string
      authorId: string
      authorType: string
      authorName: string | null
      contentJson: JSONContent
      contentMarkdown: string
      editedAt: Date | null
      createdAt: Date
      attachments: AttachmentSummary[]
      version: number
      currentRevision: number
      range: ContentRange | null
      sourceReadable: boolean
    }
  | { type: "sharedMessage"; state: "deleted"; messageId: string; deletedAt: Date }
  | { type: "sharedMessage"; state: "missing"; messageId: string }
  | {
      type: "sharedMessage"
      state: "private"
      messageId: string
      sourceStreamKind: SharedSourceStreamKind
      sourceVisibility: Visibility
    }
  | { type: "sharedMessage"; state: "truncated"; messageId: string; streamId: string }

type AccessResolvers = {
  accessibleStreams(db: Querier, workspaceId: string, streamIds: string[]): Promise<Set<string>>
  grantedSources(db: Querier, workspaceId: string, sourceMessageIds: string[]): Promise<Set<string>>
}

interface SharedMessageNodeAttrs {
  messageId?: string
  streamId?: string
  version?: number | null
  range?: ContentRange | null
}

function walkSharedMessageNodes(node: JSONContent | undefined, visit: (attrs: SharedMessageNodeAttrs) => void): void {
  if (!node) return
  if (node.type === "sharedMessage") {
    visit((node.attrs ?? {}) as SharedMessageNodeAttrs)
  }
  if (node.content) {
    for (const child of node.content) {
      walkSharedMessageNodes(child, visit)
    }
  }
}

export function collectSharedMessageIds(node: JSONContent | undefined, into: Set<string>): void {
  walkSharedMessageNodes(node, (attrs) => {
    if (attrs.messageId) into.add(attrs.messageId)
  })
}

export function collectSharedMessageRefs(node: JSONContent | undefined, into: Map<string, SharedMessageRef>): void {
  walkSharedMessageNodes(node, (attrs) => {
    if (!attrs.messageId) return
    const ref: SharedMessageRef = {
      messageId: attrs.messageId,
      version: attrs.version ?? null,
      range: attrs.range ?? null,
    }
    into.set(sharedMessageSlotKey(ref.messageId, ref.version, ref.range), ref)
  })
}

function presentedSourceStreamKind(type: StreamType): SharedSourceStreamKind {
  if (type === StreamTypes.ASIDE) return StreamTypes.SCRATCHPAD
  if (type === StreamTypes.DOC) return StreamTypes.THREAD
  return type
}

function nestsUnderRoot(stream: Stream): boolean {
  return stream.type === StreamTypes.THREAD || stream.type === StreamTypes.DOC
}

function resolveSourceForPrivatePlaceholder(
  source: Stream,
  byStreamId: ReadonlyMap<string, Stream>
): { kind: SharedSourceStreamKind; visibility: Visibility } {
  if (nestsUnderRoot(source) && source.rootStreamId) {
    const root = byStreamId.get(source.rootStreamId)
    if (root) return { kind: presentedSourceStreamKind(root.type), visibility: root.visibility }
  }
  return { kind: presentedSourceStreamKind(source.type), visibility: source.visibility }
}

interface ResolvedOkRef {
  ref: SharedMessageRef
  source: Message
  version: number
  sourceReadable: boolean
  contentJson: JSONContent
  contentMarkdown: string
}

async function hydrateSharedMessageRefsWithResolvers(
  db: Querier,
  workspaceId: string,
  refs: Iterable<SharedMessageRef>,
  resolvers: AccessResolvers
): Promise<Record<string, HydratedSharedMessage>> {
  const seeds = new Map<string, SharedMessageRef>()
  for (const ref of refs) {
    seeds.set(sharedMessageSlotKey(ref.messageId, ref.version, ref.range), ref)
  }
  if (seeds.size === 0) return {}

  const result: Record<string, HydratedSharedMessage> = {}
  const visited = new Set<string>()
  const okRefs = new Map<string, ResolvedOkRef>()
  const privateBuckets = new Map<string, { messageId: string; streamId: string }>()

  let frontier = seeds
  let depth = 0

  while (frontier.size > 0 && depth < MAX_HYDRATION_DEPTH) {
    const level = [...frontier].filter(([key]) => !visited.has(key))
    if (level.length === 0) break
    for (const [key] of level) visited.add(key)

    const ids = [...new Set(level.map(([, ref]) => ref.messageId))]
    const byId = await MessageRepository.findByIds(db, workspaceId, ids)
    const fetchedStreamIds = [...byId.values()].map((m) => m.streamId)
    const [accessibleStreams, grantedSources] = await Promise.all([
      resolvers.accessibleStreams(db, workspaceId, fetchedStreamIds),
      resolvers.grantedSources(db, workspaceId, ids),
    ])

    const live: Array<{
      key: string
      ref: SharedMessageRef
      source: Message
      version: number
      sourceReadable: boolean
    }> = []
    const versionKeys: MessageVersionKey[] = []
    for (const [key, ref] of level) {
      const source = byId.get(ref.messageId)
      if (!source) {
        result[key] = { type: "sharedMessage", state: "missing", messageId: ref.messageId }
        continue
      }
      const sourceReadable = accessibleStreams.has(source.streamId)
      if (!sourceReadable && !grantedSources.has(ref.messageId)) {
        privateBuckets.set(key, { messageId: ref.messageId, streamId: source.streamId })
        continue
      }
      if (source.deletedAt) {
        result[key] = { type: "sharedMessage", state: "deleted", messageId: ref.messageId, deletedAt: source.deletedAt }
        continue
      }
      const version = ref.version ?? source.revision
      live.push({ key, ref, source, version, sourceReadable })
      if (version !== source.revision) versionKeys.push({ messageId: ref.messageId, versionNumber: version })
    }

    const versionRows = await MessageVersionRepository.findByMessageVersions(db, workspaceId, versionKeys)

    const nextFrontier = new Map<string, SharedMessageRef>()
    for (const { key, ref, source, version, sourceReadable } of live) {
      const pinned =
        version === source.revision
          ? source.contentJson
          : versionRows.get(messageVersionKey(ref.messageId, version))?.contentJson
      if (!pinned) {
        result[key] = { type: "sharedMessage", state: "missing", messageId: ref.messageId }
        continue
      }
      const content = sliceReferenceContent(pinned, ref.range)
      okRefs.set(key, { ref, source, version, sourceReadable, ...content })
      collectSharedMessageRefs(content.contentJson, nextFrontier)
    }

    frontier = nextFrontier
    depth++
  }

  const truncated = [...frontier].filter(([key]) => !visited.has(key) && !result[key])
  if (truncated.length > 0) {
    const truncatedIds = [...new Set(truncated.map(([, ref]) => ref.messageId))]
    const truncatedMessages = await MessageRepository.findByIds(db, workspaceId, truncatedIds)
    const fetchedStreamIds = [...truncatedMessages.values()].map((m) => m.streamId)
    const [accessibleStreams, grantedSources] = await Promise.all([
      resolvers.accessibleStreams(db, workspaceId, fetchedStreamIds),
      resolvers.grantedSources(db, workspaceId, truncatedIds),
    ])
    for (const [key, ref] of truncated) {
      const msg = truncatedMessages.get(ref.messageId)
      if (!msg) {
        result[key] = { type: "sharedMessage", state: "missing", messageId: ref.messageId }
        continue
      }
      const hasAccess = accessibleStreams.has(msg.streamId) || grantedSources.has(ref.messageId)
      if (!hasAccess) {
        privateBuckets.set(key, { messageId: ref.messageId, streamId: msg.streamId })
        continue
      }
      if (msg.deletedAt) {
        result[key] = { type: "sharedMessage", state: "deleted", messageId: ref.messageId, deletedAt: msg.deletedAt }
        continue
      }
      result[key] = { type: "sharedMessage", state: "truncated", messageId: ref.messageId, streamId: msg.streamId }
    }
  }

  if (privateBuckets.size > 0) {
    const directIds = [...new Set([...privateBuckets.values()].map((entry) => entry.streamId))]
    const streams = await StreamRepository.findByIds(db, workspaceId, directIds)
    const byStreamId = new Map(streams.map((s) => [s.id, s]))
    const rootIds = [
      ...new Set(
        streams.flatMap((s) =>
          nestsUnderRoot(s) && s.rootStreamId && !byStreamId.has(s.rootStreamId) ? [s.rootStreamId] : []
        )
      ),
    ]
    if (rootIds.length > 0) {
      const roots = await StreamRepository.findByIds(db, workspaceId, rootIds)
      for (const r of roots) byStreamId.set(r.id, r)
    }
    for (const [key, { messageId, streamId }] of privateBuckets) {
      const source = byStreamId.get(streamId)
      if (!source) {
        result[key] = { type: "sharedMessage", state: "missing", messageId }
        continue
      }
      const { kind, visibility } = resolveSourceForPrivatePlaceholder(source, byStreamId)
      result[key] = {
        type: "sharedMessage",
        state: "private",
        messageId,
        sourceStreamKind: kind,
        sourceVisibility: visibility,
      }
    }
  }

  if (okRefs.size > 0) {
    const actorIds = new Set<string>()
    const attachmentMessageIds = new Set<string>()
    for (const entry of okRefs.values()) {
      actorIds.add(entry.source.authorId)
      if (entry.ref.range === null) attachmentMessageIds.add(entry.source.id)
    }
    const [authorNames, attachmentsByMessageId] = await Promise.all([
      resolveActorNames(db, workspaceId, actorIds),
      AttachmentRepository.findByMessageIds(db, workspaceId, [...attachmentMessageIds]),
    ])
    const uploadStatuses = await fetchUploadStatuses(db, workspaceId, [...attachmentsByMessageId.values()].flat())
    for (const [key, entry] of okRefs) {
      const { source, ref } = entry
      const attachments =
        ref.range === null
          ? (attachmentsByMessageId.get(source.id) ?? []).map((a) => toAttachmentSummary(a, uploadStatuses.get(a.id)))
          : []
      result[key] = {
        type: "sharedMessage",
        state: "ok",
        messageId: source.id,
        streamId: source.streamId,
        authorId: source.authorId,
        authorType: source.authorType,
        authorName: authorNames.get(source.authorId) ?? null,
        contentJson: entry.contentJson,
        contentMarkdown: entry.contentMarkdown,
        editedAt: source.editedAt,
        createdAt: source.createdAt,
        attachments,
        version: entry.version,
        currentRevision: source.revision,
        range: ref.range,
        sourceReadable: entry.sourceReadable,
      }
    }
  }

  for (const [key, ref] of seeds) {
    if (!result[key]) result[key] = { type: "sharedMessage", state: "missing", messageId: ref.messageId }
  }

  return result
}

export function hydrateSharedMessageRefs(
  db: Querier,
  workspaceId: string,
  viewerId: string,
  refs: Iterable<SharedMessageRef>
): Promise<Record<string, HydratedSharedMessage>> {
  return hydrateSharedMessageRefsWithResolvers(db, workspaceId, refs, {
    accessibleStreams: (querier, ws, ids) => listAccessibleStreamIds(querier, ws, viewerId, ids),
    grantedSources: (querier, ws, ids) =>
      SharedMessageRepository.listSourcesGrantedToViewer(querier, ws, viewerId, ids),
  })
}

export function hydrateSharedMessageRefsForRoom(
  db: Querier,
  workspaceId: string,
  targetStreamId: string,
  refs: Iterable<SharedMessageRef>
): Promise<Record<string, HydratedSharedMessage>> {
  return hydrateSharedMessageRefsWithResolvers(db, workspaceId, refs, {
    accessibleStreams: (querier, ws, ids) => listRoomReadableStreamIds(querier, ws, targetStreamId, ids),
    grantedSources: (querier, ws, ids) =>
      SharedMessageRepository.listSourcesGrantedToRoom(querier, ws, targetStreamId, ids),
  })
}

export function hydrateSharedMessageRefsForAccessibleSet(
  db: Querier,
  workspaceId: string,
  accessibleStreamIds: ReadonlySet<string>,
  refs: Iterable<SharedMessageRef>
): Promise<Record<string, HydratedSharedMessage>> {
  return hydrateSharedMessageRefsWithResolvers(db, workspaceId, refs, {
    accessibleStreams: async (_querier, _ws, ids) => new Set(ids.filter((id) => accessibleStreamIds.has(id))),
    grantedSources: (querier, ws, ids) =>
      SharedMessageRepository.listSourcesGrantedToAnyStream(querier, ws, accessibleStreamIds, ids),
  })
}

export interface DualSlotMaps {
  slots: Record<string, HydratedSharedMessage>
  sharedMessages: Record<string, HydratedSharedMessage>
}

function legacyKeyPreference(slot: HydratedSharedMessage): number {
  if (slot.state !== "ok") return -1
  return (slot.range === null ? 1_000_000 : 0) + slot.version
}

export function toDualSlotMaps(hydrated: Record<string, HydratedSharedMessage>): DualSlotMaps {
  const sharedMessages: Record<string, HydratedSharedMessage> = {}
  for (const slot of Object.values(hydrated)) {
    const existing = sharedMessages[slot.messageId]
    if (!existing || legacyKeyPreference(slot) > legacyKeyPreference(existing)) {
      sharedMessages[slot.messageId] = slot
    }
  }
  const slots: Record<string, HydratedSharedMessage> = { ...hydrated }
  for (const [messageId, slot] of Object.entries(sharedMessages)) {
    if (slot.state === "ok" && slot.range !== null) continue
    const legacyKey = sharedMessageSlotKey(messageId)
    if (!slots[legacyKey]) slots[legacyKey] = slot
  }
  return { slots, sharedMessages }
}
