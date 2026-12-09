import { isDeepStrictEqual } from "node:util"
import type { Pool, PoolClient } from "pg"
import { generateUniqueSlug } from "@threahq/backend-common"
import {
  AuthorTypes,
  BRIDGE_CONVERSATIONS_MAX_IDS,
  BRIDGE_MEMOS_MAX_IDS,
  StreamConnectionStates,
  StreamTypes,
  TitleSources,
  type BridgeActor,
  type BridgeConversation,
  type BridgeEvents,
  type BridgeMemo,
  type BridgeMessage,
  type BridgeStream,
  type StreamConnection,
} from "@threahq/types"
import { withTransaction } from "../../db"
import { OutboxRepository } from "../../lib/outbox"
import { eventId, streamContextItemId } from "../../lib/id"
import { logger } from "../../lib/logger"
import { PersonaRepository } from "../agents"
import {
  ConversationRepository,
  addStalenessFields,
  resolveConversationDelivery,
  type CapturedMemo,
  type Conversation,
  MemoRepository,
} from "@threahq/memory"
import type { FeatureFlagService } from "../feature-flags"
import { publishMemoCardUpdates, threaCaptureTimeline } from "../memos"
import { MessageRepository, applyCopyChanges } from "../messaging"
import { BotRepository } from "../public-api"
import { StreamContextRepository, contextSnippet } from "../stream-context"
import {
  StreamEventRepository,
  StreamMemberRepository,
  StreamRepository,
  normalizeStreamDescription,
  publishThreadUpdated,
  type InsertStreamParams,
  type NormalizedStreamDescription,
  type Stream,
} from "../streams"
import { ActorCopyRepository, UserRepository, syncActorCopies, syncUserCopies } from "../workspaces"
import type { BridgeClient, ConnectionAddress } from "./bridge-client"
import { StreamConnectionCursorRepository } from "./cursor-repository"
import { namedAuthors } from "./named-authors"
import { enqueueProfileRefreshes } from "./profiles"
import { StreamConnectionRepository, type ConnectionRef } from "./repository"

const PAGE_LIMIT = 200

interface Dependencies {
  pool: Pool
  bridgeClient: BridgeClient
  featureFlagService: FeatureFlagService
}

interface ActivePartnerConnection {
  workspaceId: string
  connectionId: string
  hostWorkspaceId: string
  hostWorkspaceName: string
  rootStreamId: string
  partnerVisibility: NonNullable<StreamConnection["partnerVisibility"]>
  acceptedBy: string
}

export class StreamConnectionPullService {
  private readonly pool: Pool
  private readonly bridgeClient: BridgeClient
  private readonly featureFlagService: FeatureFlagService

  constructor(deps: Dependencies) {
    this.pool = deps.pool
    this.bridgeClient = deps.bridgeClient
    this.featureFlagService = deps.featureFlagService
  }

  async pull(ref: ConnectionRef, options: { streamId?: string } = {}): Promise<boolean> {
    const flag = await this.featureFlagService.getWorkspaceFlag(ref.workspaceId, "streamConnections")
    if (flag !== "on") {
      logger.info({ ...ref }, "Skipped a shared channel pull: connections are off for the workspace")
      return false
    }
    const connection = toActivePartner(
      ref,
      await StreamConnectionRepository.findById(this.pool, ref.workspaceId, ref.connectionId)
    )
    if (!connection) {
      logger.info({ ...ref }, "Skipped a shared channel pull: the connection is not an active partner")
      return false
    }

    const address = bridgeAddress(connection)
    const manifest = await this.bridgeClient.getManifest(address)
    const [root] = manifest.streams
    if (!root || root.id !== connection.rootStreamId || root.parentStreamId !== null) {
      throw new Error(`Manifest of connection ${connection.connectionId} does not start at its shared channel`)
    }

    const streams = options.streamId
      ? manifest.streams.filter((stream) => stream.id === options.streamId)
      : manifest.streams
    if (streams.length === 0) return false
    for (const hostStream of streams) {
      const after = await this.locked(connection, (client) => ensureCopyStream(client, connection, hostStream))
      if (after === null) return false
      let cursor = after
      const head = BigInt(hostStream.head)
      while (cursor < head) {
        const page = await this.bridgeClient.listEvents(address, {
          streamId: hostStream.id,
          after: cursor,
          limit: PAGE_LIMIT,
        })
        const next = BigInt(page.cursor)
        if (next < cursor || (page.hasMore && next === cursor)) {
          throw new Error(`Bridge page of ${hostStream.id} moved its cursor from ${cursor} to ${next}`)
        }
        const applied = await this.locked(connection, (client) =>
          applyPage(client, connection, hostStream.id, cursor, page)
        )
        if (!applied) return false
        cursor = next
        if (!page.hasMore) break
      }
    }
    if (options.streamId) return true
    return (await this.syncConversations(connection, address)) && this.syncMemos(connection, address)
  }

  private async syncConversations(connection: ActivePartnerConnection, address: ConnectionAddress): Promise<boolean> {
    const { workspaceId, hostWorkspaceId, rootStreamId } = connection
    const held = await ConversationRepository.listCopyVersions(this.pool, workspaceId, hostWorkspaceId, rootStreamId)
    const heldVersions = new Map(held.map((copy) => [copy.id, copy.version]))
    const index = await this.bridgeClient.getConversationIndex(address)
    const changed = index.conversations
      .filter((conversation) => {
        const version = heldVersions.get(conversation.id)
        return version === undefined || version < conversation.version
      })
      .map((conversation) => conversation.id)

    for (let start = 0; start < changed.length; start += BRIDGE_CONVERSATIONS_MAX_IDS) {
      const { conversations } = await this.bridgeClient.getConversations(
        address,
        changed.slice(start, start + BRIDGE_CONVERSATIONS_MAX_IDS)
      )
      const applied = await this.locked(connection, (client) => applyConversations(client, connection, conversations))
      if (applied === null) return false
    }
    return true
  }

  private async syncMemos(connection: ActivePartnerConnection, address: ConnectionAddress): Promise<boolean> {
    const { workspaceId, hostWorkspaceId, rootStreamId } = connection
    const held = await MemoRepository.listCopyVersions(this.pool, workspaceId, hostWorkspaceId, rootStreamId)
    const heldVersions = new Map(held.map((copy) => [copy.id, copy.cardVersion]))
    const index = await this.bridgeClient.getMemoIndex(address)
    const shared = new Set(index.memos.map((memo) => memo.id))
    const changed = index.memos
      .filter((memo) => (heldVersions.get(memo.id) ?? 0) < memo.cardVersion)
      .map((memo) => memo.id)

    const withdrawn = held.filter((copy) => !shared.has(copy.id))
    if (withdrawn.length > 0) {
      const deleted = await this.locked(connection, (client) =>
        MemoRepository.deleteCopies(client, workspaceId, hostWorkspaceId, withdrawn)
      )
      if (deleted === null) return false
    }

    for (let start = 0; start < changed.length; start += BRIDGE_MEMOS_MAX_IDS) {
      const { memos } = await this.bridgeClient.getMemos(address, changed.slice(start, start + BRIDGE_MEMOS_MAX_IDS))
      const applied = await this.locked(connection, (client) => applyMemos(client, connection, memos))
      if (applied === null) return false
    }
    return true
  }

  private locked<T>(connection: ActivePartnerConnection, write: (client: PoolClient) => Promise<T>): Promise<T | null> {
    return withTransaction(this.pool, async (client) => {
      const current = await StreamConnectionRepository.findByIdForUpdate(
        client,
        connection.workspaceId,
        connection.connectionId
      )
      if (!toActivePartner(connection, current)) {
        logger.info({ ...connection }, "Stopped a shared channel pull: the connection is no longer active")
        return null
      }
      return write(client)
    })
  }
}

export function toActivePartner(
  ref: ConnectionRef,
  connection: StreamConnection | null
): ActivePartnerConnection | null {
  if (connection?.role !== "partner" || connection.state !== StreamConnectionStates.ACTIVE) return null
  const { remoteWorkspaceId, remoteWorkspaceName, partnerVisibility, acceptedBy } = connection
  if (!remoteWorkspaceId || !remoteWorkspaceName || !partnerVisibility || !acceptedBy) {
    throw new Error(`Active partner connection ${connection.id} is missing its host or acceptance`)
  }
  return {
    workspaceId: ref.workspaceId,
    connectionId: connection.id,
    hostWorkspaceId: remoteWorkspaceId,
    hostWorkspaceName: remoteWorkspaceName,
    rootStreamId: connection.streamId,
    partnerVisibility,
    acceptedBy,
  }
}

export function bridgeAddress(connection: ActivePartnerConnection): ConnectionAddress {
  return {
    workspaceId: connection.hostWorkspaceId,
    connectionId: connection.connectionId,
    callerWorkspaceId: connection.workspaceId,
  }
}

async function ensureCopyStream(
  client: PoolClient,
  connection: ActivePartnerConnection,
  host: BridgeStream
): Promise<bigint> {
  const { workspaceId } = connection
  const existing = await StreamRepository.findById(client, workspaceId, host.id)
  const copy = existing
    ? assertCopyOf(connection, existing, host.parentStreamId)
    : await insertCopyStream(client, connection, host)
  await syncCopyMetadata(client, copy, host)
  return StreamConnectionCursorRepository.findForStream(client, workspaceId, connection.connectionId, host.id)
}

function assertCopyOf(connection: ActivePartnerConnection, stream: Stream, parentStreamId: string | null): Stream {
  const isCopy =
    stream.originWorkspaceId === connection.hostWorkspaceId &&
    stream.parentStreamId === parentStreamId &&
    (stream.rootStreamId ?? stream.id) === connection.rootStreamId
  if (!isCopy) {
    throw new Error(
      `Stream ${stream.id} in ${connection.workspaceId} is not a copy in connection ${connection.connectionId}`
    )
  }
  return stream
}

async function insertCopyStream(
  client: PoolClient,
  connection: ActivePartnerConnection,
  host: BridgeStream
): Promise<Stream> {
  const { workspaceId } = connection
  let stream: Stream
  if (host.parentStreamId === null) {
    if (!host.slug) throw new Error(`Shared channel ${host.id} has no slug`)
    stream = await StreamRepository.insert(client, {
      id: host.id,
      workspaceId,
      type: StreamTypes.CHANNEL,
      slug: await copySlug(client, workspaceId, host.slug, null),
      ...hostDisplayName(host),
      ...hostDescription(host),
      visibility: connection.partnerVisibility,
      originWorkspaceId: connection.hostWorkspaceId,
      createdBy: connection.acceptedBy,
    })
    await StreamMemberRepository.insert(client, workspaceId, stream.id, connection.acceptedBy)
  } else {
    const parent = await StreamRepository.findById(client, workspaceId, host.parentStreamId)
    if (!parent || !host.parentAnchorId) {
      throw new Error(`Thread ${host.id} hangs off ${host.parentStreamId}, which has no copy`)
    }
    assertCopyOf(connection, parent, parent.parentStreamId)
    stream = await StreamRepository.insert(client, {
      id: host.id,
      workspaceId,
      type: StreamTypes.THREAD,
      parentStreamId: parent.id,
      parentAnchorId: host.parentAnchorId,
      rootStreamId: connection.rootStreamId,
      ...hostDisplayName(host),
      visibility: connection.partnerVisibility,
      originWorkspaceId: connection.hostWorkspaceId,
      createdBy: connection.acceptedBy,
    })
    await insertThreadLandmark(client, parent, stream)
  }
  await OutboxRepository.insert(client, "stream:created", { workspaceId, streamId: stream.id, stream })
  return stream
}

async function insertThreadLandmark(client: PoolClient, parent: Stream, thread: Stream): Promise<void> {
  const anchor = await MessageRepository.findById(client, parent.workspaceId, thread.parentAnchorId!)
  if (!anchor || anchor.streamId !== parent.id || anchor.deletedAt) return
  await StreamContextRepository.insertMany(client, [
    {
      id: streamContextItemId(),
      workspaceId: parent.workspaceId,
      streamId: parent.id,
      rootStreamId: parent.rootStreamId ?? parent.id,
      category: "thread",
      refKind: "thread",
      refId: thread.id,
      groupKey: thread.id,
      sourceMessageId: anchor.id,
      authorId: anchor.authorId,
      occurredAt: anchor.createdAt,
      sequence: anchor.sequence,
      snippet: contextSnippet(anchor.contentMarkdown),
      detail: {},
    },
  ])
}

function copySlug(client: PoolClient, workspaceId: string, hostSlug: string, copyId: string | null): Promise<string> {
  return generateUniqueSlug(hostSlug, (candidate) =>
    StreamRepository.slugExistsInWorkspace(client, workspaceId, candidate, copyId)
  )
}

async function syncCopyMetadata(client: PoolClient, copy: Stream, host: BridgeStream): Promise<void> {
  const { workspaceId } = copy
  const slug = host.slug && copy.slug ? await copySlug(client, workspaceId, host.slug, copy.id) : undefined
  const slugChanged = slug !== undefined && slug !== copy.slug
  const description = hostDescription(host)
  const descriptionChanged =
    copy.description !== description.description ||
    !isDeepStrictEqual(copy.descriptionJson ?? null, description.descriptionJson)
  const nameChanged = copy.displayName !== host.displayName

  if (slugChanged || descriptionChanged) {
    await StreamRepository.update(client, workspaceId, copy.id, {
      ...(slugChanged ? { slug } : {}),
      ...(descriptionChanged ? description : {}),
    })
  }
  if (nameChanged) {
    await StreamRepository.updateDisplayName(client, {
      workspaceId,
      streamId: copy.id,
      displayName: host.displayName,
      source: COPY_NAME_SOURCE,
    })
  }
  if (slugChanged || descriptionChanged || nameChanged) {
    const stream = await StreamRepository.findById(client, workspaceId, copy.id)
    await OutboxRepository.insert(client, "stream:updated", { workspaceId, streamId: copy.id, stream: stream! })
  }

  const archivedAt = host.archivedAt ? new Date(host.archivedAt) : null
  if ((copy.archivedAt !== null) !== (archivedAt !== null)) await setCopyArchived(client, copy, archivedAt)
}

const COPY_NAME_SOURCE = TitleSources.EXPLICIT

function hostDisplayName(host: BridgeStream): Pick<InsertStreamParams, "displayName" | "displayNameSource"> {
  return host.displayName === null ? {} : { displayName: host.displayName, displayNameSource: COPY_NAME_SOURCE }
}

function hostDescription(host: BridgeStream): NormalizedStreamDescription {
  if (!host.descriptionJson) return { description: null, descriptionJson: null }
  return normalizeStreamDescription({ descriptionJson: host.descriptionJson })!
}

async function setCopyArchived(client: PoolClient, copy: Stream, archivedAt: Date | null): Promise<void> {
  const stream = await StreamRepository.update(client, copy.workspaceId, copy.id, { archivedAt })
  if (!stream) throw new Error(`Copy ${copy.id} vanished while archiving`)
  const event = await StreamEventRepository.insert(client, {
    id: eventId(),
    workspaceId: stream.workspaceId,
    streamId: stream.id,
    eventType: archivedAt ? "stream_archived" : "stream_unarchived",
    payload: archivedAt ? { archivedAt: stream.archivedAt } : {},
    actorType: AuthorTypes.SYSTEM,
  })
  await OutboxRepository.insert(client, archivedAt ? "stream:archived" : "stream:unarchived", {
    workspaceId: stream.workspaceId,
    streamId: stream.id,
    stream,
    event,
    threadStreamIds: await StreamRepository.listArchivalCascadeIds(client, stream.workspaceId, stream.id),
  })
  if (stream.type === StreamTypes.THREAD) await publishThreadUpdated(client, stream, { includeReplyCount: false })
}

async function applyPage(
  client: PoolClient,
  connection: ActivePartnerConnection,
  streamId: string,
  after: bigint,
  page: BridgeEvents
): Promise<boolean> {
  const { workspaceId, connectionId } = connection
  const cursor = await StreamConnectionCursorRepository.findForStream(client, workspaceId, connectionId, streamId)
  if (cursor !== after) return false
  const stream = await StreamRepository.findById(client, workspaceId, streamId)
  if (!stream) throw new Error(`Copy ${streamId} is missing from ${workspaceId}`)

  const insertedCopies = await syncUserCopies(client, {
    workspaceId,
    originWorkspaceId: connection.hostWorkspaceId,
    originWorkspaceName: connection.hostWorkspaceName,
    users: page.users,
  })
  if (insertedCopies.length > 0) await enqueueProfileRefreshes(client, [{ workspaceId, connectionId }])
  await syncActorCopies(client, {
    workspaceId,
    originWorkspaceId: connection.hostWorkspaceId,
    actors: page.actors,
  })
  const messages = page.changes.flatMap((change) => (change.kind === "message" ? [change.message] : []))
  const named = namedAuthors(messages)
  await assertUsersAreCopies(client, connection, messages, named.userIds)
  await assertActorsAreCopies(client, connection, named, page.actors)
  await applyCopyChanges(client, workspaceId, stream, page.changes, connectionId)
  await StreamConnectionCursorRepository.upsert(client, {
    workspaceId,
    connectionId,
    streamId,
    hostSequence: BigInt(page.cursor),
  })
  return true
}

async function applyConversations(
  client: PoolClient,
  connection: ActivePartnerConnection,
  conversations: BridgeConversation[]
): Promise<void> {
  const { workspaceId, hostWorkspaceId, rootStreamId } = connection
  const streams = await StreamRepository.findByIds(client, workspaceId, [
    ...new Set(conversations.map((conversation) => conversation.streamId)),
  ])
  for (const stream of streams) {
    if (stream.originWorkspaceId !== hostWorkspaceId || (stream.rootStreamId ?? stream.id) !== rootStreamId) {
      throw new Error(`Stream ${stream.id} in ${workspaceId} is not a copy in connection ${connection.connectionId}`)
    }
  }
  const streamById = new Map(streams.map((stream) => [stream.id, stream]))
  const placed = conversations.filter((conversation) => streamById.has(conversation.streamId))
  const { inserted, updated } = await ConversationRepository.upsertCopies(client, workspaceId, hostWorkspaceId, placed)
  const written = new Set([...inserted, ...updated].map((conversation) => conversation.id))
  const skipped = placed.filter((conversation) => !written.has(conversation.id))
  if (skipped.length > 0) {
    const held = new Set(
      (await ConversationRepository.listCopyVersions(client, workspaceId, hostWorkspaceId, rootStreamId)).map(
        (copy) => copy.id
      )
    )
    const foreign = skipped.find((conversation) => !held.has(conversation.id))
    if (foreign) {
      throw new Error(
        `Conversation ${foreign.id} in ${workspaceId} is not a copy in connection ${connection.connectionId}`
      )
    }
  }

  const delivery = new Map<string, Awaited<ReturnType<typeof resolveConversationDelivery>>>()
  for (const conversation of [...inserted, ...updated]) {
    if (delivery.has(conversation.streamId)) continue
    delivery.set(
      conversation.streamId,
      await resolveConversationDelivery(client, streamById.get(conversation.streamId) ?? null)
    )
  }
  const payload = (conversation: Conversation) => ({
    workspaceId,
    streamId: conversation.streamId,
    conversationId: conversation.id,
    conversation: addStalenessFields(conversation),
    ...delivery.get(conversation.streamId),
    settlingMessageIds: [],
  })
  await OutboxRepository.insertMany(client, [
    ...inserted.map((conversation) => ({ eventType: "conversation:created" as const, payload: payload(conversation) })),
    ...updated.map((conversation) => ({ eventType: "conversation:updated" as const, payload: payload(conversation) })),
  ])
}

async function applyMemos(client: PoolClient, connection: ActivePartnerConnection, memos: BridgeMemo[]): Promise<void> {
  const { workspaceId, hostWorkspaceId, rootStreamId } = connection
  const streams = await StreamRepository.findByIds(client, workspaceId, [
    ...new Set(memos.map((memo) => memo.streamId)),
  ])
  for (const stream of streams) {
    if (stream.originWorkspaceId !== hostWorkspaceId || (stream.rootStreamId ?? stream.id) !== rootStreamId) {
      throw new Error(`Stream ${stream.id} in ${workspaceId} is not a copy in connection ${connection.connectionId}`)
    }
  }
  const copied = new Set(streams.map((stream) => stream.id))
  const placed = memos.filter((memo) => copied.has(memo.streamId))
  const { inserted, updated } = await MemoRepository.upsertCopies(
    client,
    workspaceId,
    hostWorkspaceId,
    rootStreamId,
    placed
  )
  const written = new Set([...inserted, ...updated])
  const skipped = placed.filter((memo) => !written.has(memo.id))
  if (skipped.length > 0) {
    const held = new Set(
      (await MemoRepository.listCopyVersions(client, workspaceId, hostWorkspaceId, rootStreamId)).map((copy) => copy.id)
    )
    const foreign = skipped.find((memo) => !held.has(memo.id))
    if (foreign) {
      throw new Error(`Memo ${foreign.id} in ${workspaceId} is not a copy in connection ${connection.connectionId}`)
    }
  }
  await publishMemoCardUpdates(client, workspaceId, updated)
  if (inserted.length === 0) return

  const insertedIds = new Set(inserted)
  const captures = new Map<string, CapturedMemo[]>()
  for (const memo of placed) {
    if (!insertedIds.has(memo.id)) continue
    captures.set(memo.streamId, [
      ...(captures.get(memo.streamId) ?? []),
      {
        memoId: memo.id,
        title: memo.title,
        abstract: memo.abstract,
        knowledgeType: memo.knowledgeType,
        sourceMessageIds: memo.sourceMessageIds,
        conversationId: memo.conversationId,
        ownerUserId: null,
        dueAt: null,
        replacesMemoIds: [],
      },
    ])
  }
  for (const [streamId, memos] of captures) {
    await threaCaptureTimeline.recordCaptured(client, { workspaceId, streamId, memos })
  }
  await OutboxRepository.insertMany(
    client,
    inserted.map((memoId) => ({
      eventType: "memo:created" as const,
      payload: { workspaceId, streamId: rootStreamId, memoId },
    }))
  )
}

async function assertUsersAreCopies(
  client: PoolClient,
  connection: ActivePartnerConnection,
  messages: BridgeMessage[],
  ids: Set<string>
): Promise<void> {
  const origins = await UserRepository.findOrigins(client, connection.workspaceId, [...ids])
  for (const id of ids) {
    const origin = origins.get(id)
    if (origin && origin !== connection.hostWorkspaceId) {
      throw new Error(`User ${id} in a page of connection ${connection.connectionId} is not a copy from its host`)
    }
  }
  for (const { authorId, authorType } of messages) {
    if (authorId.startsWith("usr_") && authorType !== AuthorTypes.USER) {
      throw new Error(`User ${authorId} in a page of connection ${connection.connectionId} is typed as a ${authorType}`)
    }
  }
}

async function assertActorsAreCopies(
  client: PoolClient,
  connection: ActivePartnerConnection,
  named: { personaIds: Set<string>; botIds: Set<string> },
  listed: BridgeActor[]
): Promise<void> {
  const personaIds = new Set(named.personaIds)
  const botIds = new Set(named.botIds)
  const listedIds = new Set(listed.map((actor) => actor.id))
  for (const id of listedIds) (id.startsWith("persona_") ? personaIds : botIds).add(id)

  const where = `in a page of connection ${connection.connectionId}`
  const personas = await PersonaRepository.findByIds(client, connection.workspaceId, [...personaIds])
  for (const persona of personas) {
    if (persona.workspaceId !== null) throw new Error(`Persona ${persona.id} ${where} is not a copy from its host`)
    if (listedIds.has(persona.id)) throw new Error(`Persona ${persona.id} ${where} is built in and cannot be copied`)
  }
  const [bot] = await BotRepository.findByIds(client, connection.workspaceId, [...botIds])
  if (bot) throw new Error(`Bot ${bot.id} ${where} is not a copy from its host`)
  const origins = await ActorCopyRepository.findOrigins(client, connection.workspaceId, [...personaIds, ...botIds])
  for (const [id, origin] of origins) {
    if (origin !== connection.hostWorkspaceId) throw new Error(`Actor ${id} ${where} is not a copy from its host`)
  }
}
