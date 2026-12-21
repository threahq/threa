import type { Pool, PoolClient } from "pg"
import { anchorMessageId } from "@threahq/record"
import { UnknownNodeTypeError } from "@threahq/prosemirror"
import {
  AttachmentSafetyStatuses,
  AttachmentUploadStatuses,
  AuthorTypes,
  StreamConnectionStates,
  type StreamConnection,
  type BridgeActor,
  type BridgeAttachmentResponse,
  type BridgeChange,
  type BridgeConversation,
  type BridgeConversationIndex,
  type BridgeConversations,
  type BridgeEvents,
  type BridgeManifest,
  type BridgeMemo,
  type BridgeMemoIndex,
  type BridgeMemos,
  type BridgeMessage,
  type BridgeProfiles,
  type BridgeStream,
  type BridgeUser,
  type EventType,
  type JSONContent,
  type ThreaMark,
  isBroadcastSlug,
} from "@threahq/types"
import { withClient, type Querier } from "../../db"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { PersonaRepository } from "../agents"
import { AttachmentRepository, AttachmentUploadRepository, type Attachment } from "../attachments"
import {
  ConversationRepository,
  readableByPartner,
  type PartnerViewableMessage,
  type SharedConversation,
  type SharedTree,
  MemoRepository,
  type Memo,
} from "@threahq/memory"
import type { FeatureFlagService } from "../feature-flags"
import { MessageRepository, deriveContentMarkdown, type Message } from "../messaging"
import { BotRepository } from "../public-api"
import { StreamEventRepository, StreamRepository, normalizeStreamDescription, type Stream } from "../streams"
import { UserRepository, userAvatarToken } from "../workspaces"
import { copyDownloadBudgetMs } from "./copy-attachment-worker"
import { connectionNotFound, writeRefused } from "./errors"

const URL_SIGNING_MARGIN_SECONDS = 60
import { namedAuthors } from "./named-authors"
import { StreamConnectionRepository } from "./repository"

type EventRule = "message" | "moved" | "withheld"

const EVENT_RULES: Record<EventType, EventRule> = {
  message_created: "message",
  message_edited: "message",
  message_deleted: "message",
  reaction_added: "message",
  reaction_removed: "message",
  "messages:moved": "moved",
  member_joined: "withheld",
  member_added: "withheld",
  member_left: "withheld",
  description_set: "withheld",
  thread_created: "withheld",
  stream_archived: "withheld",
  stream_unarchived: "withheld",
  companion_response: "withheld",
  command_dispatched: "withheld",
  command_completed: "withheld",
  command_failed: "withheld",
  command_progress: "withheld",
  "agent_session:started": "withheld",
  "agent_session:completed": "withheld",
  "agent_session:failed": "withheld",
  "agent_session:interrupted": "withheld",
  "agent_session:deleted": "withheld",
  "memos:captured": "withheld",
  "agent:follow_up_scheduled": "withheld",
  "agent:follow_up_cancelled": "withheld",
  brief_updated: "withheld",
  "delegation:created": "withheld",
  "delegation:status_changed": "withheld",
  "subagent:created": "withheld",
  "subagent:status_changed": "withheld",
  "bot_access:requested": "withheld",
  "bot_access:status_changed": "withheld",
  "decision:requested": "withheld",
  "decision:resolved": "withheld",
  call_started: "withheld",
  call_ended: "withheld",
  "aside:anchored": "withheld",
  "doc:created": "withheld",
  "doc:edited": "withheld",
  "doc:activity": "withheld",
  "doc:moved": "withheld",
}

type NodeRule =
  | "keep"
  | "agentBlock"
  | "mention"
  | "messageRef"
  | "channelLink"
  | "inAppLink"
  | "attachmentReference"
  | "memoEmbed"
  | "docEmbed"

export const BRIDGE_NODE_RULES: ReadonlyMap<string, NodeRule> = new Map<string, NodeRule>([
  ["doc", "keep"],
  ["paragraph", "keep"],
  ["heading", "keep"],
  ["codeBlock", "keep"],
  ["blockquote", "keep"],
  ["agentBlock", "agentBlock"],
  ["bulletList", "keep"],
  ["orderedList", "keep"],
  ["listItem", "keep"],
  ["taskList", "keep"],
  ["taskItem", "keep"],
  ["table", "keep"],
  ["tableRow", "keep"],
  ["tableHeader", "keep"],
  ["tableCell", "keep"],
  ["text", "keep"],
  ["hardBreak", "keep"],
  ["horizontalRule", "keep"],
  ["mention", "mention"],
  ["slashCommand", "keep"],
  ["emoji", "keep"],
  ["math", "keep"],
  ["giphyEmbed", "keep"],
  ["sharedMessage", "messageRef"],
  ["quoteReply", "messageRef"],
  ["channelLink", "channelLink"],
  ["inAppLink", "inAppLink"],
  ["attachmentReference", "attachmentReference"],
  ["memoEmbed", "memoEmbed"],
  ["docEmbed", "docEmbed"],
])

const BRIDGE_MARKS: Record<ThreaMark["type"], true> = { bold: true, italic: true, strike: true, code: true, link: true }

export interface BridgeCaller {
  workspaceId: string
  connectionId: string
  callerWorkspaceId: string
}

interface ContentScope {
  tree: ReadonlySet<string>
  messages: ReadonlyMap<string, Message>
  attachmentIds: ReadonlySet<string>
  inboundMentions: ReadonlySet<string> | null
}

interface Dependencies {
  pool: Pool
  featureFlagService: FeatureFlagService
  storage: StorageProvider
}

export class StreamConnectionExportService {
  private readonly pool: Pool
  private readonly featureFlagService: FeatureFlagService
  private readonly storage: StorageProvider

  constructor(deps: Dependencies) {
    this.pool = deps.pool
    this.featureFlagService = deps.featureFlagService
    this.storage = deps.storage
  }

  async getManifest(caller: BridgeCaller): Promise<BridgeManifest> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const { tree } = await loadSharedTree(client, caller)
      const treeIds = new Set(tree.map((stream) => stream.id))
      const heads = await StreamEventRepository.listHeadSequences(client, caller.workspaceId, [...treeIds])
      const descriptions = tree.flatMap((stream) => (stream.descriptionJson ? [stream.descriptionJson] : []))
      const scope = await loadContentScope(client, caller.workspaceId, treeIds, descriptions)
      return { streams: tree.map((stream) => toBridgeStream(stream, heads.get(stream.id) ?? 0n, scope)) }
    })
  }

  async listEvents(caller: BridgeCaller & { streamId: string; after: bigint; limit: number }): Promise<BridgeEvents> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const { tree } = await loadSharedTree(client, caller)
      const treeIds = new Set(tree.map((stream) => stream.id))
      if (!treeIds.has(caller.streamId)) throw connectionNotFound()

      const heads = await StreamEventRepository.listHeadSequences(client, caller.workspaceId, [caller.streamId])
      const head = heads.get(caller.streamId) ?? 0n
      const events = await StreamEventRepository.list(client, caller.workspaceId, caller.streamId, {
        afterSequence: caller.after,
        beforeSequence: head + 1n,
        limit: caller.limit,
      })
      const hasMore = events.length === caller.limit
      const caughtUp = caller.after > head ? caller.after : head
      const cursor = hasMore ? events[events.length - 1].sequence : caughtUp

      const messageIds = [...new Set(events.flatMap((event) => changedMessageIds(event.eventType, event.payload)))]
      const messages = await MessageRepository.findByIds(client, caller.workspaceId, messageIds)
      const shared = messageIds.flatMap((id) => {
        const message = messages.get(id)
        if (!message) throw new Error(`Message ${id} named by an event of stream ${caller.streamId} does not exist`)
        return isShared(message, caller.streamId) ? [message] : []
      })
      const attachments = await AttachmentRepository.findByMessageIds(
        client,
        caller.workspaceId,
        shared.map((message) => message.id)
      )
      const scope = await loadContentScope(
        client,
        caller.workspaceId,
        treeIds,
        shared.map((message) => message.contentJson)
      )

      const callerAuthors = await findCallerAuthors(client, caller, shared)
      const changes = messageIds.map((id): BridgeChange => {
        const message = messages.get(id)!
        return isShared(message, caller.streamId)
          ? { kind: "message", message: toBridgeMessage(message, attachments.get(id) ?? [], scope, callerAuthors) }
          : { kind: "message_removed", messageId: id }
      })
      const named = namedAuthors(shared)
      const users = await loadNamedUsers(client, caller, named.userIds)
      const actors = await loadNamedActors(client, caller.workspaceId, named)
      return { changes, users, actors, cursor: cursor.toString(), hasMore }
    })
  }

  async getAttachment(caller: BridgeCaller & { attachmentId: string }): Promise<BridgeAttachmentResponse> {
    await this.assertEnabled(caller.workspaceId)
    const { attachment, upload } = await withClient(this.pool, async (client) => {
      const servedStreamIds = await loadServedStreamIds(client, caller)
      const attachment = await AttachmentRepository.findById(client, caller.workspaceId, caller.attachmentId)
      const message = attachment?.messageId
        ? await MessageRepository.findById(client, caller.workspaceId, attachment.messageId)
        : null
      if (!attachment || !message || message.deletedAt !== null || !servedStreamIds.has(message.streamId)) {
        throw connectionNotFound()
      }
      const upload = await AttachmentUploadRepository.findByAttachmentId(client, caller.workspaceId, attachment.id)
      return { attachment, upload }
    })

    switch (attachment.safetyStatus) {
      case AttachmentSafetyStatuses.CLEAN:
        return {
          status: "ready",
          url: await this.storage.getSignedDownloadUrl(attachment.storagePath, {
            expiresIn: Math.ceil(copyDownloadBudgetMs(attachment.sizeBytes) / 1000) + URL_SIGNING_MARGIN_SECONDS,
          }),
        }
      case AttachmentSafetyStatuses.PENDING_UPLOAD:
      case AttachmentSafetyStatuses.PENDING_SCAN:
        return upload?.status === AttachmentUploadStatuses.FAILED ||
          upload?.status === AttachmentUploadStatuses.ABANDONED
          ? { status: "failed" }
          : { status: "pending" }
      case AttachmentSafetyStatuses.QUARANTINED:
        return { status: "blocked" }
      case AttachmentSafetyStatuses.E2E_UNSCANNED:
        return { status: "failed" }
    }
  }

  async getProfiles(caller: BridgeCaller & { userIds: string[] }): Promise<BridgeProfiles> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const servedStreamIds = await loadServedStreamIds(client, caller)
      const users = (await UserRepository.findByIds(client, caller.workspaceId, caller.userIds)).filter(
        (user) => user.originWorkspaceId !== caller.callerWorkspaceId
      )
      const participants = await MessageRepository.filterParticipants(
        client,
        caller.workspaceId,
        [...servedStreamIds],
        users.map((user) => user.id)
      )
      return {
        users: users
          .filter((user) => participants.has(user.id))
          .map((user) => ({
            id: user.id,
            name: user.name,
            avatar: user.avatarUrl ? userAvatarToken(user.avatarUrl) : null,
          })),
      }
    })
  }

  async getMemoIndex(caller: BridgeCaller): Promise<BridgeMemoIndex> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const { connection, tree } = await loadSharedTree(client, caller)
      const memos = await MemoRepository.listSharedVersions(
        client,
        caller.workspaceId,
        connection.streamId,
        tree.map((stream) => stream.id)
      )
      return { memos }
    })
  }

  async getMemos(caller: BridgeCaller & { memoIds: string[] }): Promise<BridgeMemos> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const { connection, tree } = await loadSharedTree(client, caller)
      const treeIds = tree.map((stream) => stream.id)
      const rows = await MemoRepository.findSharedWithEmbeddings(
        client,
        caller.workspaceId,
        connection.streamId,
        treeIds,
        caller.memoIds
      )
      const participants = await MessageRepository.filterParticipants(client, caller.workspaceId, treeIds, [
        ...new Set(rows.flatMap(({ memo }) => memo.participantIds)),
      ])
      return { memos: rows.map((row) => toBridgeMemo(row, participants)) }
    })
  }

  async getConversationIndex(caller: BridgeCaller): Promise<BridgeConversationIndex> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const { tree } = await loadSharedTree(client, caller)
      const conversations = await ConversationRepository.listSharedVersions(
        client,
        caller.workspaceId,
        tree.map((stream) => stream.id)
      )
      return { conversations }
    })
  }

  async getConversations(caller: BridgeCaller & { conversationIds: string[] }): Promise<BridgeConversations> {
    await this.assertEnabled(caller.workspaceId)
    return withClient(this.pool, async (client) => {
      const { connection, tree } = await loadSharedTree(client, caller)
      const treeIds = tree.map((stream) => stream.id)
      const rows = await ConversationRepository.findShared(client, caller.workspaceId, treeIds, caller.conversationIds)
      const conversations = rows.map((row) => row.conversation)
      const streamOf = await MessageRepository.findStreamIdsByIds(client, caller.workspaceId, [
        ...new Set(conversations.flatMap((c) => [...c.messageIds, ...c.secondaryMessageIds])),
      ])
      const inTree = new Set(treeIds)
      const participants = await MessageRepository.filterParticipants(client, caller.workspaceId, treeIds, [
        ...new Set(conversations.flatMap((c) => c.participantIds)),
      ])
      return {
        conversations: rows.map((row) =>
          toBridgeConversation(row, connection.streamId, (id) => inTree.has(streamOf.get(id) ?? ""), participants)
        ),
      }
    })
  }

  private async assertEnabled(workspaceId: string): Promise<void> {
    const flag = await this.featureFlagService.getWorkspaceFlag(workspaceId, "streamConnections")
    if (flag !== "on") throw connectionNotFound()
  }
}

export async function loadSharedTree(
  client: PoolClient,
  caller: BridgeCaller,
  { lock = false }: { lock?: boolean } = {}
): Promise<{ connection: StreamConnection; tree: Stream[] }> {
  const connection = lock
    ? await StreamConnectionRepository.findByIdForUpdate(client, caller.workspaceId, caller.connectionId)
    : await StreamConnectionRepository.findById(client, caller.workspaceId, caller.connectionId)
  const shared =
    connection?.role === "host" &&
    connection.state === StreamConnectionStates.ACTIVE &&
    connection.remoteWorkspaceId === caller.callerWorkspaceId
  if (!shared) throw connectionNotFound()

  const root = await StreamRepository.findById(client, caller.workspaceId, connection.streamId)
  if (!root) throw new Error(`Shared channel ${connection.streamId} is missing from ${caller.workspaceId}`)

  return { connection, tree: await listTree(client, caller.workspaceId, root) }
}

async function listTree(db: Querier, workspaceId: string, root: Stream): Promise<Stream[]> {
  const threadsByParent = new Map<string, Stream[]>()
  for (const thread of await StreamRepository.listThreadsByRoot(db, workspaceId, root.id)) {
    if (!thread.parentStreamId || !anchorMessageId(thread)) continue
    threadsByParent.set(thread.parentStreamId, [...(threadsByParent.get(thread.parentStreamId) ?? []), thread])
  }
  const tree = [root]
  for (let i = 0; i < tree.length; i++) tree.push(...(threadsByParent.get(tree[i].id) ?? []))
  return tree
}

export async function findSharedTree(db: Querier, workspaceId: string, streamId: string): Promise<SharedTree | null> {
  const [hosted] = await StreamConnectionRepository.listActiveHostConnectionsForStreams(db, [{ workspaceId, streamId }])
  if (!hosted) return null
  const stream = await StreamRepository.findById(db, workspaceId, streamId)
  const root = stream?.rootStreamId ? await StreamRepository.findById(db, workspaceId, stream.rootStreamId) : stream
  if (!root) throw new Error(`Shared stream ${streamId} has no root in ${workspaceId}`)
  const streamIds = new Set((await listTree(db, workspaceId, root)).map((s) => s.id))
  return streamIds.has(streamId) ? { rootStreamId: root.id, streamIds } : null
}

export async function viewAsPartner<M extends PartnerViewableMessage>(
  db: Querier,
  workspaceId: string,
  tree: SharedTree | null,
  messages: M[]
): Promise<M[]> {
  if (!tree) return messages
  const inTree = messages.filter(
    (message) => tree.streamIds.has(message.streamId) && isShared(message, message.streamId)
  )
  const scope = await loadContentScope(
    db,
    workspaceId,
    tree.streamIds,
    inTree.map((message) => message.contentJson)
  )
  return inTree.map((message) => {
    const contentJson = exportDoc(message.contentJson, scope)
    return { ...message, contentJson, contentMarkdown: deriveContentMarkdown(contentJson) }
  })
}

async function loadServedStreamIds(client: PoolClient, caller: BridgeCaller): Promise<Set<string>> {
  const connection = await StreamConnectionRepository.findById(client, caller.workspaceId, caller.connectionId)
  if (connection?.role !== "partner") {
    const { tree } = await loadSharedTree(client, caller)
    return new Set(tree.map((stream) => stream.id))
  }
  if (connection.state !== StreamConnectionStates.ACTIVE || connection.remoteWorkspaceId !== caller.callerWorkspaceId) {
    throw connectionNotFound()
  }
  const threads = await StreamRepository.listThreadsByRoot(client, caller.workspaceId, connection.streamId)
  return new Set([connection.streamId, ...threads.map((thread) => thread.id)])
}

function changedMessageIds(eventType: string, payload: unknown): string[] {
  if (!Object.hasOwn(EVENT_RULES, eventType)) throw new Error(`Unknown stream event type ${eventType}`)
  switch (EVENT_RULES[eventType as EventType]) {
    case "message": {
      const { messageId } = payload as { messageId?: unknown }
      if (typeof messageId !== "string") throw new Error(`A ${eventType} event names no message`)
      return [messageId]
    }
    case "moved":
      return (payload as { messages: Array<{ id: string }> }).messages.map((message) => message.id)
    case "withheld":
      return []
  }
}

function toBridgeStream(stream: Stream, head: bigint, scope: ContentScope): BridgeStream {
  const description = stream.descriptionJson
    ? normalizeStreamDescription({ descriptionJson: exportDoc(stream.descriptionJson, scope) })
    : undefined
  return {
    id: stream.id,
    parentStreamId: stream.parentStreamId,
    parentAnchorId: stream.parentAnchorId,
    slug: stream.slug,
    displayName: stream.displayName,
    description: description?.description ?? null,
    descriptionJson: description?.descriptionJson ?? null,
    archivedAt: stream.archivedAt?.toISOString() ?? null,
    head: head.toString(),
  }
}

async function loadNamedUsers(client: PoolClient, caller: BridgeCaller, ids: Set<string>): Promise<BridgeUser[]> {
  const users = await UserRepository.findByIds(client, caller.workspaceId, [...ids])
  return users
    .filter((user) => user.originWorkspaceId !== caller.callerWorkspaceId)
    .map((user) => ({ id: user.id, name: user.name, slug: user.slug }))
}

async function findCallerAuthors(client: PoolClient, caller: BridgeCaller, messages: Message[]): Promise<Set<string>> {
  const userAuthorIds = [
    ...new Set(
      messages.filter((message) => message.authorType === AuthorTypes.USER).map((message) => message.authorId)
    ),
  ]
  const origins = await UserRepository.findOrigins(client, caller.workspaceId, userAuthorIds)
  return new Set(userAuthorIds.filter((id) => origins.get(id) === caller.callerWorkspaceId))
}

async function loadNamedActors(
  client: PoolClient,
  workspaceId: string,
  { personaIds, botIds }: { personaIds: Set<string>; botIds: Set<string> }
): Promise<BridgeActor[]> {
  const personas = await PersonaRepository.findByIds(client, workspaceId, [...personaIds])
  const bots = await BotRepository.findByIds(client, workspaceId, [...botIds])
  const custom = personas.filter((persona) => persona.workspaceId === workspaceId && persona.managedBy !== "user")
  return [...custom, ...bots].map(({ id, name, avatarEmoji }) => ({ id, name, avatarEmoji }))
}

function isShared(message: Pick<Message, "streamId" | "deletedAt">, streamId: string): boolean {
  return message.streamId === streamId && message.deletedAt === null
}

function toBridgeMemo(
  {
    memo,
    conversationId,
    streamId,
    embedding,
  }: { memo: Memo; conversationId: string; streamId: string; embedding: number[] | null },
  participants: ReadonlySet<string>
): BridgeMemo {
  if (!embedding) throw new Error(`Shared memo ${memo.id} has no embedding`)
  return {
    id: memo.id,
    conversationId,
    streamId,
    title: memo.title,
    abstract: memo.abstract,
    keyPoints: memo.keyPoints,
    sourceMessageIds: memo.sourceMessageIds,
    participantIds: memo.participantIds.filter((id) => participants.has(id)),
    knowledgeType: memo.knowledgeType,
    tags: memo.tags,
    version: memo.version,
    cardVersion: memo.cardVersion,
    embedding,
    createdAt: memo.createdAt.toISOString(),
    earliestSourceAt: memo.earliestSourceAt?.toISOString() ?? null,
    latestSourceAt: memo.latestSourceAt?.toISOString() ?? null,
  }
}

function toBridgeConversation(
  shared: SharedConversation,
  rootStreamId: string,
  isInTree: (messageId: string) => boolean,
  participants: ReadonlySet<string>
): BridgeConversation {
  const { conversation, version } = shared
  return {
    id: conversation.id,
    streamId: conversation.streamId,
    ...readableByPartner(shared, rootStreamId),
    topicSummaryRevision: conversation.topicSummaryRevision ?? 0,
    status: conversation.status,
    messageIds: conversation.messageIds.filter(isInTree),
    secondaryMessageIds: conversation.secondaryMessageIds.filter(isInTree),
    participantIds: conversation.participantIds.filter((id) => participants.has(id)),
    completenessScore: conversation.completenessScore,
    confidence: conversation.confidence,
    version,
    lastActivityAt: conversation.lastActivityAt.toISOString(),
    createdAt: conversation.createdAt.toISOString(),
  }
}

function toBridgeMessage(
  message: Message,
  attachments: Attachment[],
  scope: ContentScope,
  callerAuthors: ReadonlySet<string>
): BridgeMessage {
  if (message.ciphertext) throw new Error(`Message ${message.id} is end-to-end encrypted and cannot be shared`)
  const contentJson = exportDoc(message.contentJson, scope)
  return {
    id: message.id,
    streamId: message.streamId,
    authorId: message.authorId,
    authorType: message.authorType,
    contentJson,
    contentMarkdown: deriveContentMarkdown(contentJson),
    reactions: message.reactions,
    revision: message.revision,
    editedAt: message.editedAt?.toISOString() ?? null,
    createdAt: message.createdAt.toISOString(),
    attachments: attachments.map((attachment) => ({
      id: attachment.id,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      safetyStatus: attachment.safetyStatus,
      width: attachment.width,
      height: attachment.height,
    })),
    clientMessageId: callerAuthors.has(message.authorId) ? message.clientMessageId : null,
  }
}

async function loadContentScope(
  client: Querier,
  workspaceId: string,
  tree: ReadonlySet<string>,
  docs: JSONContent[]
): Promise<ContentScope> {
  const messageIds = new Set<string>()
  const attachmentIds = new Set<string>()
  const visit = (node: JSONContent): void => {
    const rule = BRIDGE_NODE_RULES.get(node.type ?? "")
    if (rule === "messageRef" || rule === "inAppLink") {
      const messageId = attr(node, "messageId")
      if (messageId) messageIds.add(messageId)
    } else if (rule === "attachmentReference") {
      const id = attr(node, "id")
      if (id) attachmentIds.add(id)
    }
    node.content?.forEach(visit)
  }
  docs.forEach(visit)

  const messages = await MessageRepository.findByIds(client, workspaceId, [...messageIds])
  const reachable = await AttachmentRepository.listReachableFromStreams(
    client,
    workspaceId,
    [...attachmentIds],
    [...tree]
  )
  return { tree, messages, attachmentIds: reachable, inboundMentions: null }
}

export interface ImportedContent {
  contentJson: JSONContent
  contentMarkdown: string
}

export async function importDoc(
  client: PoolClient,
  params: {
    workspaceId: string
    partnerWorkspaceIds: string[]
    tree: Stream[]
    attachmentIds: string[]
    doc: JSONContent
  }
): Promise<ImportedContent> {
  const { workspaceId, partnerWorkspaceIds, doc } = params
  const userIds = [...new Set(collectMentionIds(doc).filter((id) => id.startsWith("usr_")))]
  const origins = await UserRepository.findOrigins(client, workspaceId, userIds)
  const allowedOrigins = new Set(partnerWorkspaceIds)
  const mentions = new Set(
    userIds.filter((id) => {
      const origin = origins.get(id)
      return origin === null || (origin !== undefined && allowedOrigins.has(origin))
    })
  )
  try {
    const contentJson = exportDoc(doc, {
      tree: new Set(params.tree.map((stream) => stream.id)),
      messages: new Map(),
      attachmentIds: new Set(params.attachmentIds),
      inboundMentions: mentions,
    })
    return { contentJson, contentMarkdown: deriveContentMarkdown(contentJson) }
  } catch (error) {
    if (error instanceof UnknownNodeTypeError || error instanceof UnknownContentError) {
      throw writeRefused("Content is not valid")
    }
    throw error
  }
}

function collectMentionIds(node: JSONContent): string[] {
  const own = BRIDGE_NODE_RULES.get(node.type ?? "") === "mention" ? [attr(node, "id") ?? ""] : []
  return [...own, ...(node.content ?? []).flatMap(collectMentionIds)]
}

class UnknownContentError extends Error {}

function exportDoc(doc: JSONContent, scope: ContentScope): JSONContent {
  if (doc.type !== "doc") throw new UnknownContentError(`A document's root is ${doc.type}, not doc`)
  return exportNode(doc, scope)!
}

function exportNode(node: JSONContent, scope: ContentScope): JSONContent | null {
  const rule = BRIDGE_NODE_RULES.get(node.type ?? "")
  if (!rule) throw new UnknownNodeTypeError(node.type ?? "")
  for (const mark of node.marks ?? []) {
    if (!Object.hasOwn(BRIDGE_MARKS, mark.type)) throw new UnknownContentError(`Unknown mark type ${mark.type}`)
  }

  switch (rule) {
    case "keep":
      break
    case "agentBlock":
      if (scope.inboundMentions) return exportNode({ type: "blockquote", content: node.content }, scope)
      break
    case "mention":
      if (scope.inboundMentions) {
        const slug = attr(node, "slug")
        if (!scope.inboundMentions.has(attr(node, "id") ?? "") || isBroadcastSlug(slug?.toLowerCase() ?? "")) {
          return asText(node, slug ? `@${slug}` : null)
        }
      }
      break
    case "messageRef":
      if (!pointsIntoTree(attr(node, "messageId"), scope) || !scope.tree.has(attr(node, "streamId") ?? "")) return null
      break
    case "channelLink":
      if (!scope.tree.has(attr(node, "id") ?? "")) {
        const slug = attr(node, "slug")
        return asText(node, slug ? `#${slug}` : null)
      }
      break
    case "inAppLink": {
      const messageId = attr(node, "messageId")
      const inTree =
        scope.tree.has(attr(node, "streamId") ?? "") && (messageId === null || pointsIntoTree(messageId, scope))
      if (!inTree) return asText(node, attr(node, "name"))
      break
    }
    case "attachmentReference":
      if (!scope.attachmentIds.has(attr(node, "id") ?? "")) return null
      break
    case "memoEmbed":
    case "docEmbed":
      return asText(node, attr(node, "title"))
  }

  if (!node.content) return node
  return {
    ...node,
    content: node.content.map((child) => exportNode(child, scope)).filter((child) => child !== null),
  }
}

function pointsIntoTree(messageId: string | null, scope: ContentScope): boolean {
  const message = messageId ? scope.messages.get(messageId) : undefined
  return message !== undefined && scope.tree.has(message.streamId)
}

function attr(node: JSONContent, key: string): string | null {
  const value = node.attrs?.[key]
  return typeof value === "string" && value.length > 0 ? value : null
}

function asText(node: JSONContent, text: string | null): JSONContent | null {
  if (!text) return null
  return node.marks ? { type: "text", text, marks: node.marks } : { type: "text", text }
}
