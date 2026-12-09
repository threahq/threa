import type { Pool, PoolClient, QueryConfig } from "pg"
import type { Querier } from "@threahq/backend-common"
import type { AIResidencyPolicy } from "@threahq/agent-runtime"
import type { AccessResolvable, RecordMessage, StreamAccess } from "@threahq/record"
import type { AuthorType, KnowledgeType } from "@threahq/types"
import type { LinkPreviewContext } from "./link-preview-context"

export interface MemoryHost {
  access: StreamAccess<AccessResolvable, never>
  streams: StreamGate
  partner: PartnerView
  context: ContextEnrichment
  actors: ActorDirectory
  captures: CaptureTimeline
  sql: MemorySqlExtensions
  writes: WriteAuthority
  residency: AIResidencyPolicy
}

export interface StreamGate {
  isSealed(db: Querier, workspaceId: string, streamId: string): Promise<boolean>
  isMirror(db: Querier, workspaceId: string, streamId: string): Promise<boolean>
  sealedStreamSql(workspaceId: string, streamIdColumn: string): QueryConfig
  filterSealed(db: Querier, workspaceId: string, streamIds: string[]): Promise<string[]>
}

export interface SharedTree {
  rootStreamId: string
  streamIds: ReadonlySet<string>
}

export type PartnerViewableMessage = Pick<RecordMessage, "streamId" | "deletedAt" | "contentJson" | "contentMarkdown">

export interface PartnerView {
  findSharedTree(db: Querier, workspaceId: string, streamId: string): Promise<SharedTree | null>
  viewMessages<M extends PartnerViewableMessage>(
    db: Querier,
    workspaceId: string,
    tree: SharedTree | null,
    messages: M[]
  ): Promise<M[]>
}

export interface AttachmentWithExtractionContext {
  filename: string
  mimeType: string
  extraction: { contentType: string; summary: string; fullText: string | null } | null
}

export interface MessageContext {
  attachments: Map<string, AttachmentWithExtractionContext[]>
  linkPreviews: Map<string, LinkPreviewContext[]>
}

export interface LoadMessageContextParams {
  workspaceId: string
  messageIds: string[]
  awaitMessage: Pick<RecordMessage, "id" | "contentMarkdown" | "contentJson">
  awaitAttachmentIds: string[]
  shared: boolean
}

export interface ContextEnrichment {
  messageAttachmentIds(db: Querier, workspaceId: string, messageId: string): Promise<string[]>
  loadMessageContext(pool: Pool, params: LoadMessageContextParams): Promise<MessageContext>
  extraThreadAnchorIds(
    db: Querier,
    workspaceId: string,
    streamId: string,
    range: { afterSequence: bigint; beforeSequence: bigint }
  ): Promise<string[]>
  cardAnchorParentConversationId(db: Querier, workspaceId: string, anchorId: string): Promise<string | undefined>
  memoLanguage(db: Querier, workspaceId: string): Promise<string | null>
  enrichWithLinkPreviews<M extends Pick<RecordMessage, "id" | "contentMarkdown" | "contentJson">>(
    db: Querier,
    workspaceId: string,
    messages: M[]
  ): Promise<M[]>
}

export interface ActorRef {
  kind: AuthorType
  id: string
}

export interface ActorDirectory {
  displayNames(db: Querier, workspaceId: string, actors: ActorRef[]): Promise<Map<string, string>>
  sessionProvenance(db: Querier, workspaceId: string, sessionId: string): Promise<SessionProvenance | null>
}

export interface SessionProvenance {
  personaId: string
  personaName: string
  streamId: string
}

export interface CapturedMemo {
  memoId: string
  title: string
  abstract: string
  knowledgeType: KnowledgeType
  sourceMessageIds: string[]
  conversationId: string | null
  ownerUserId: string | null
  dueAt: Date | null
  replacesMemoIds: string[]
}

export interface CaptureTimeline {
  recordCaptured(
    tx: PoolClient,
    params: { workspaceId: string; streamId: string; memos: CapturedMemo[] }
  ): Promise<void>
  recordEdited(tx: PoolClient, params: { workspaceId: string; memoIds: string[] }): Promise<void>
  recordRetired(tx: PoolClient, params: { workspaceId: string; memoIds: string[] }): Promise<void>
}

export interface MemorySqlExtensions {
  sessionStartedAtSql(workspaceId: string, memoAlias: string): QueryConfig
}

export type WritePrincipal = { kind: "user"; userId: string } | { kind: "bot"; botId: string }

export interface WriteAuthority {
  assertWritable(
    tx: PoolClient,
    params: { workspaceId: string; streamId: string; principal: WritePrincipal }
  ): Promise<void>
  readOnlyCopyError(): Error
}

export type MemoryQueryHost = Pick<MemoryHost, "access" | "sql">
