import type { Pool, PoolClient, QueryConfig } from "pg"
import type { Querier } from "@threahq/backend-common"
import type { AIResidencyPolicy } from "@threahq/agent-runtime"
import type { AccessResolvable, RecordMessage, StreamAccess } from "@threahq/record"
import type { AuthorType, KnowledgeType } from "@threahq/types"
import type { LinkPreviewContext } from "./link-preview-context"

/** Everything memory needs from the product it runs inside. Built once by the host and passed into memory's services. */
export interface MemoryHost {
  /** The record access rule, already bound to the host's policy. */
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

/** Streams memory must not read (sealed) or must not extract from (mirrors of another workspace's stream). */
export interface StreamGate {
  isSealed(db: Querier, workspaceId: string, streamId: string): Promise<boolean>
  isMirror(db: Querier, workspaceId: string, streamId: string): Promise<boolean>
  /** TRUE when the stream at `streamIdColumn` (a trusted column ref) is sealed. Rechecks `workspace_id` against `workspaceId`. */
  sealedStreamSql(workspaceId: string, streamIdColumn: string): QueryConfig
  /** The sealed streams among `streamIds`: search cannot read their content and reports how many it skipped. */
  filterSealed(db: Querier, workspaceId: string, streamIds: string[]): Promise<string[]>
}

/** The streams of a channel this workspace shares as host, while it is shared. */
export interface SharedTree {
  rootStreamId: string
  streamIds: ReadonlySet<string>
}

export type PartnerViewableMessage = Pick<RecordMessage, "streamId" | "deletedAt" | "contentJson" | "contentMarkdown">

/** A stream another workspace reads: extraction sees only what the partner sees. */
export interface PartnerView {
  findSharedTree(db: Querier, workspaceId: string, streamId: string): Promise<SharedTree | null>
  /** Without a tree the messages come back as they are. */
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
  /** Only completed previews. */
  linkPreviews: Map<string, LinkPreviewContext[]>
}

export interface LoadMessageContextParams {
  workspaceId: string
  messageIds: string[]
  /** The message whose link previews are awaited, unless `shared`. */
  awaitMessage: Pick<RecordMessage, "id" | "contentMarkdown" | "contentJson">
  awaitAttachmentIds: string[]
  /** A shared channel's partner sees no link previews: none are awaited or returned. */
  shared: boolean
}

export interface ContextEnrichment {
  messageAttachmentIds(db: Querier, workspaceId: string, messageId: string): Promise<string[]>
  /** Waits for host-side processing, so it runs on the pool and never inside a transaction (INV-41). */
  loadMessageContext(pool: Pool, params: LoadMessageContextParams): Promise<MessageContext>
  /** Non-message timeline items that anchor threads, bounded by sequence (exclusive). */
  extraThreadAnchorIds(
    db: Querier,
    workspaceId: string,
    streamId: string,
    range: { afterSequence: bigint; beforeSequence: bigint }
  ): Promise<string[]>
  /** The conversation a timeline-item anchor was spawned from, when the host records one. */
  cardAnchorParentConversationId(db: Querier, workspaceId: string, anchorId: string): Promise<string | undefined>
  /** The workspace's configured memo language, untrimmed; null when unset. */
  memoLanguage(db: Querier, workspaceId: string): Promise<string | null>
  /** The messages with link-preview context appended to their content, where the host has any. */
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
  /** Display names keyed by actor id; actors the host does not know are absent. */
  displayNames(db: Querier, workspaceId: string, actors: ActorRef[]): Promise<Map<string, string>>
  /** The agent session that authored a memo; null when the host has no such session. */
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
  /** Who owes an action item and when it is due, as stored; null on every other type. */
  ownerUserId: string | null
  dueAt: Date | null
  /** Memos this capture superseded in the same transaction. */
  replacesMemoIds: string[]
}

/** INV-69. Runs inside memory's memo-insert transaction; `tx` is that transaction's client. */
export interface CaptureTimeline {
  recordCaptured(
    tx: PoolClient,
    params: { workspaceId: string; streamId: string; memos: CapturedMemo[] }
  ): Promise<void>
  /** A memo's content changed in place; runs in the edit's transaction. */
  recordEdited(tx: PoolClient, params: { workspaceId: string; memoIds: string[] }): Promise<void>
  /** A capture took these memos out of active memory (superseded, handed on, or done); runs in its transaction. */
  recordRetired(tx: PoolClient, params: { workspaceId: string; memoIds: string[] }): Promise<void>
}

export interface MemorySqlExtensions {
  /** When the authoring agent session started, correlated to `memoAlias`.source_session_id; NULL when unknown. */
  sessionStartedAtSql(workspaceId: string, memoAlias: string): QueryConfig
}

export type WritePrincipal = { kind: "user"; userId: string } | { kind: "bot"; botId: string }

export interface WriteAuthority {
  /** Throws an HttpError when `principal` may not write memos into the stream. Runs in `tx`. */
  assertWritable(
    tx: PoolClient,
    params: { workspaceId: string; streamId: string; principal: WritePrincipal }
  ): Promise<void>
  /** The error for editing a memo this workspace holds only as a read-only copy. */
  readOnlyCopyError(): Error
}

/** What memo queries need from the host: the access rule and SQL extensions. */
export type MemoryQueryHost = Pick<MemoryHost, "access" | "sql">
