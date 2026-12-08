import type { QueryConfig } from "pg"
import { composeSql, sql, type Querier } from "@threahq/backend-common"
import { detectSearchConfig } from "@threahq/backend-common/text-search-config"
import {
  AuthorTypes,
  MemoryModes,
  type IngestOp,
  type JSONContent,
  type MemoryMode,
  type StreamType,
  type Visibility,
} from "@threahq/types"
import { DELETED_MESSAGE_CONTENT } from "./content"

export type IngestRefKind = "container" | "thread" | "message"
type IngestRefState = "reference" | "live" | "deleted"
export type ContainerKind = Extract<IngestOp, { op: "container.upsert" }>["kind"]

/** What the source last said about a container; only container refs carry it. */
export interface ContainerFacts {
  kind: ContainerKind
  external: boolean
}

export interface IngestRef {
  kind: IngestRefKind
  externalId: string
  recordId: string
  state: IngestRefState
  externalVersion: number
  membersVersion: number
  external: boolean
  hidden: boolean
  hiddenVersion: number
}

export interface IngestRefWrite {
  kind: IngestRefKind
  externalId: string
  recordId: string
  state: IngestRefState
  version: number
  permalink: string | null
  container?: ContainerFacts
}

export interface IngestAuthorWrite {
  userId: string
  name: string
  timezone: string | null
  locale: string | null
  version: number
  guest: boolean
  external: boolean
  deactivated: boolean
}

export interface IngestStreamInsert {
  id: string
  type: StreamType
  visibility: Visibility
  displayName: string | null
  rootStreamId: string | null
  parentStreamId: string | null
  parentAnchorId: string | null
  createdBy: string
}

export interface IngestMessageInsert {
  id: string
  streamId: string
  sequence: number
  authorId: string
  contentJson: JSONContent
  contentMarkdown: string
  createdAt: string
  editedAt: string | null
}

export interface IngestMessageUpdate {
  id: string
  contentJson: JSONContent
  contentMarkdown: string
  editedAt: string | null
}

interface IngestRefRow {
  kind: IngestRefKind
  external_id: string
  record_id: string
  state: IngestRefState
  external_version: string
  members_version: string
  external: boolean
  hidden: boolean
  hidden_version: string
}

/** TRUE when the root stream `rootAlias` (a trusted alias) is a hidden container. */
export function hiddenRootSql(workspaceId: string, rootAlias: string): QueryConfig {
  return composeSql`EXISTS (
    SELECT 1 FROM ingest_refs hidden_ref
    WHERE hidden_ref.workspace_id = ${workspaceId}
      AND hidden_ref.record_id = ${sql`${sql.raw(`${rootAlias}.id`)}`}
      AND hidden_ref.hidden_at IS NOT NULL
  )`
}

/**
 * TRUE when the stream id at `streamIdColumn` (a trusted column ref) is one memory must not read: a hidden container,
 * a stream under one, or a stream that no longer exists, so work queued before a purge finds nothing to do.
 */
export function sealedStreamSql(workspaceId: string, streamIdColumn: string): QueryConfig {
  return composeSql`NOT EXISTS (
    SELECT 1 FROM streams sealed_s
    LEFT JOIN ingest_refs sealed_ref ON sealed_ref.workspace_id = sealed_s.workspace_id
      AND sealed_ref.record_id = COALESCE(sealed_s.root_stream_id, sealed_s.id)
      AND sealed_ref.hidden_at IS NOT NULL
    WHERE sealed_s.workspace_id = ${workspaceId}
      AND sealed_s.id = ${sql`${sql.raw(streamIdColumn)}`}
      AND sealed_ref.record_id IS NULL
  )`
}

/** Versions are below 2^53 by the ingest contract, so a BIGINT reads back as an exact number. */
export const IngestRepository = {
  /** Serializes every batch for one (workspace, source) until the transaction ends. */
  async lockSource(db: Querier, workspaceId: string, source: string): Promise<void> {
    await db.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${workspaceId} || ':' || ${source}, 0))`)
  },

  async findRefs(
    db: Querier,
    workspaceId: string,
    source: string,
    keys: Array<{ kind: IngestRefKind; externalId: string }>
  ): Promise<IngestRef[]> {
    if (keys.length === 0) return []
    const result = await db.query<IngestRefRow>(sql`
      SELECT kind, external_id, record_id, state, external_version, members_version, external,
             hidden_at IS NOT NULL AS hidden, hidden_version
      FROM ingest_refs
      WHERE workspace_id = ${workspaceId} AND source = ${source}
        AND (kind, external_id) IN (
          SELECT * FROM unnest(${keys.map((key) => key.kind)}::text[], ${keys.map((key) => key.externalId)}::text[])
        )
    `)
    return result.rows.map((row) => ({
      kind: row.kind,
      externalId: row.external_id,
      recordId: row.record_id,
      state: row.state,
      externalVersion: Number(row.external_version),
      membersVersion: Number(row.members_version),
      external: row.external,
      hidden: row.hidden,
      hiddenVersion: Number(row.hidden_version),
    }))
  },

  /**
   * Each stream's memory mode, its row held against a switch until the transaction ends: a switch to off returns only
   * once every batch that read the stream as on has committed.
   */
  async lockMemoryModes(db: Querier, workspaceId: string, streamIds: string[]): Promise<Map<string, MemoryMode>> {
    if (streamIds.length === 0) return new Map()
    const result = await db.query<{ id: string; memory_mode: MemoryMode }>(sql`
      SELECT id, memory_mode FROM streams
      WHERE workspace_id = ${workspaceId} AND id = ANY(${streamIds})
      FOR SHARE
    `)
    return new Map(result.rows.map((row) => [row.id, row.memory_mode]))
  },

  /** The source's containers that take no messages: memory switched off, or hidden. */
  async listOffContainerIds(db: Querier, workspaceId: string, source: string): Promise<string[]> {
    const result = await db.query<{ external_id: string }>(sql`
      SELECT r.external_id
      FROM ingest_refs r
      JOIN streams s ON s.workspace_id = r.workspace_id AND s.id = r.record_id
      WHERE r.workspace_id = ${workspaceId} AND r.source = ${source} AND r.kind = 'container'
        AND (s.memory_mode = ${MemoryModes.OFF} OR r.hidden_at IS NOT NULL)
      ORDER BY r.external_id
    `)
    return result.rows.map((row) => row.external_id)
  },

  /**
   * Applies each `container.hidden.set` newer than the last one applied to its container. Hiding keeps the first
   * hide's time; un-hiding clears it.
   */
  async setHidden(
    db: Querier,
    workspaceId: string,
    source: string,
    entries: Array<{ externalId: string; hidden: boolean; version: number }>
  ): Promise<void> {
    if (entries.length === 0) return
    await db.query(sql`
      UPDATE ingest_refs r
      SET hidden_at = CASE WHEN u.hidden THEN COALESCE(r.hidden_at, NOW()) END,
          hidden_version = u.version, updated_at = NOW()
      FROM unnest(
        ${entries.map((entry) => entry.externalId)}::text[],
        ${entries.map((entry) => entry.hidden)}::boolean[],
        ${entries.map((entry) => entry.version)}::bigint[]
      ) AS u(external_id, hidden, version)
      WHERE r.workspace_id = ${workspaceId} AND r.source = ${source} AND r.kind = 'container'
        AND r.external_id = u.external_id AND r.hidden_version < u.version
    `)
  },

  async filterSealedStreams(db: Querier, workspaceId: string, streamIds: string[]): Promise<string[]> {
    if (streamIds.length === 0) return []
    const result = await db.query<{ id: string }>(
      composeSql`SELECT candidate.id FROM unnest(${streamIds}::text[]) AS candidate(id)
        WHERE ${sealedStreamSql(workspaceId, "candidate.id")}`
    )
    return result.rows.map((row) => row.id)
  },

  /**
   * Hard-deletes each container stream, its threads, and everything memory derived from them: messages, conversations,
   * every memo citing any of their messages or conversations (mixed memos included), extraction state, members, and
   * the source's refs, and the outbox events still carrying them. Stream rows are locked first, then messages, the
   * containers' before their threads' and by id within each, the order placements lock messages in: a pass holding one
   * finishes before this runs, and one that starts after finds no row. Returns the ids of the streams removed.
   */
  async purgeContainers(db: Querier, workspaceId: string, source: string, containerIds: string[]): Promise<string[]> {
    if (containerIds.length === 0) return []
    const locked = await db.query<{ id: string; parent_anchor_id: string | null }>(sql`
      SELECT id, parent_anchor_id FROM streams
      WHERE workspace_id = ${workspaceId} AND (id = ANY(${containerIds}) OR root_stream_id = ANY(${containerIds}))
      ORDER BY id
      FOR UPDATE
    `)
    const streamIds = locked.rows.map((row) => row.id)
    if (streamIds.length === 0) return []
    const anchorIds = locked.rows.flatMap((row) => (row.parent_anchor_id ? [row.parent_anchor_id] : []))
    const lockedMessages = await db.query<{ id: string }>(sql`
      SELECT id FROM messages WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
      ORDER BY stream_id = ANY(${containerIds}) DESC, id
      FOR UPDATE
    `)
    const messageIds = lockedMessages.rows.map((row) => row.id)
    await db.query(sql`
      DELETE FROM memos
      WHERE workspace_id = ${workspaceId}
        AND (
          source_stream_ids && ${streamIds}::text[]
          OR source_message_ids && ${messageIds}::text[]
          OR source_message_id = ANY(${messageIds}::text[])
          OR source_conversation_id IN (
            SELECT id FROM conversations WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
          )
        )
    `)
    await db.query(sql`
      DELETE FROM memo_pending_items WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM memo_stream_state WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM message_conversation_state WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM conversations WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM boundary_pending_messages
      WHERE workspace_id = ${workspaceId} AND root_stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM ingest_refs
      WHERE workspace_id = ${workspaceId} AND source = ${source}
        AND record_id = ANY(${[...streamIds, ...anchorIds, ...messageIds]}::text[])
    `)
    await db.query(sql`
      DELETE FROM outbox
      WHERE payload->>'workspaceId' = ${workspaceId} AND payload->>'streamId' = ANY(${streamIds}::text[])
    `)
    await db.query(sql`
      DELETE FROM stream_members WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM messages WHERE workspace_id = ${workspaceId} AND stream_id = ANY(${streamIds})
    `)
    await db.query(sql`
      DELETE FROM streams WHERE workspace_id = ${workspaceId} AND id = ANY(${streamIds})
    `)
    return streamIds
  },

  /** The source's own link for each ingested message, keyed by `msg_` id; messages without one are absent. */
  async findMessagePermalinks(db: Querier, workspaceId: string, messageIds: string[]): Promise<Map<string, string>> {
    if (messageIds.length === 0) return new Map()
    const result = await db.query<{ record_id: string; permalink: string }>(sql`
      SELECT record_id, permalink FROM ingest_refs
      WHERE workspace_id = ${workspaceId} AND kind = 'message' AND record_id = ANY(${messageIds})
        AND permalink IS NOT NULL
    `)
    return new Map(result.rows.map((row) => [row.record_id, row.permalink]))
  },

  async upsertRefs(db: Querier, workspaceId: string, source: string, refs: IngestRefWrite[]): Promise<void> {
    if (refs.length === 0) return
    await db.query(sql`
      INSERT INTO ingest_refs (
        workspace_id, source, kind, external_id, record_id, state, external_version, permalink, container_kind, external
      )
      SELECT ${workspaceId}, ${source}, u.kind, u.external_id, u.record_id, u.state, u.version, u.permalink,
             u.container_kind, u.external
      FROM unnest(
        ${refs.map((ref) => ref.kind)}::text[],
        ${refs.map((ref) => ref.externalId)}::text[],
        ${refs.map((ref) => ref.recordId)}::text[],
        ${refs.map((ref) => ref.state)}::text[],
        ${refs.map((ref) => ref.version)}::bigint[],
        ${refs.map((ref) => ref.permalink)}::text[],
        ${refs.map((ref) => ref.container?.kind ?? null)}::text[],
        ${refs.map((ref) => ref.container?.external ?? false)}::boolean[]
      ) AS u(kind, external_id, record_id, state, version, permalink, container_kind, external)
      ON CONFLICT (workspace_id, source, kind, external_id) DO UPDATE
        SET state = EXCLUDED.state, external_version = EXCLUDED.external_version,
            permalink = COALESCE(EXCLUDED.permalink, ingest_refs.permalink),
            container_kind = EXCLUDED.container_kind, external = EXCLUDED.external, updated_at = NOW()
        WHERE ingest_refs.external_version < EXCLUDED.external_version
           OR (EXCLUDED.state = 'deleted' AND ingest_refs.state <> 'deleted')
    `)
  },

  async switchMemoryOff(db: Querier, workspaceId: string, streamIds: string[]): Promise<void> {
    if (streamIds.length === 0) return
    await db.query(sql`
      UPDATE streams SET memory_mode = ${MemoryModes.OFF}
      WHERE workspace_id = ${workspaceId} AND id = ANY(${streamIds})
    `)
  },

  async setMembersVersions(
    db: Querier,
    workspaceId: string,
    source: string,
    entries: Array<{ externalId: string; version: number }>
  ): Promise<void> {
    if (entries.length === 0) return
    await db.query(sql`
      UPDATE ingest_refs r
      SET members_version = u.version, updated_at = NOW()
      FROM unnest(
        ${entries.map((entry) => entry.externalId)}::text[],
        ${entries.map((entry) => entry.version)}::bigint[]
      ) AS u(external_id, version)
      WHERE r.workspace_id = ${workspaceId} AND r.source = ${source} AND r.kind = 'container'
        AND r.external_id = u.external_id AND r.members_version < u.version
    `)
  },

  async findAuthorVersions(db: Querier, workspaceId: string, userIds: string[]): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map()
    const result = await db.query<{ user_id: string; external_version: string }>(sql`
      SELECT user_id, external_version FROM ingest_users
      WHERE workspace_id = ${workspaceId} AND user_id = ANY(${userIds})
    `)
    return new Map(result.rows.map((row) => [row.user_id, Number(row.external_version)]))
  },

  /** The record `users` row follows only the authors whose `ingest_users` guard admits the version. */
  async upsertAuthors(db: Querier, workspaceId: string, source: string, authors: IngestAuthorWrite[]): Promise<void> {
    if (authors.length === 0) return
    await db.query(sql`
      WITH incoming AS (
        SELECT * FROM unnest(
          ${authors.map((author) => author.userId)}::text[],
          ${authors.map((author) => author.name)}::text[],
          ${authors.map((author) => author.timezone)}::text[],
          ${authors.map((author) => author.locale)}::text[],
          ${authors.map((author) => author.version)}::bigint[],
          ${authors.map((author) => author.guest)}::boolean[],
          ${authors.map((author) => author.external)}::boolean[],
          ${authors.map((author) => author.deactivated)}::boolean[]
        ) AS a(user_id, name, timezone, locale, version, guest, external, deactivated)
      ),
      admitted AS (
        INSERT INTO ingest_users (workspace_id, user_id, source, external_version, guest, external, deactivated_at)
        SELECT ${workspaceId}, a.user_id, ${source}, a.version, a.guest, a.external,
               CASE WHEN a.deactivated THEN NOW() END
        FROM incoming a
        ON CONFLICT (workspace_id, user_id) DO UPDATE
          SET external_version = EXCLUDED.external_version, guest = EXCLUDED.guest, external = EXCLUDED.external,
              deactivated_at = CASE
                WHEN EXCLUDED.deactivated_at IS NULL THEN NULL
                ELSE COALESCE(ingest_users.deactivated_at, EXCLUDED.deactivated_at)
              END,
              updated_at = NOW()
          WHERE ingest_users.external_version < EXCLUDED.external_version
        RETURNING user_id
      )
      INSERT INTO users (id, workspace_id, name, timezone, locale)
      SELECT a.user_id, ${workspaceId}, a.name, a.timezone, a.locale
      FROM incoming a
      JOIN admitted ON admitted.user_id = a.user_id
      ON CONFLICT (workspace_id, id) DO UPDATE
        SET name = EXCLUDED.name, timezone = EXCLUDED.timezone, locale = EXCLUDED.locale
    `)
  },

  async insertStreams(db: Querier, workspaceId: string, streams: IngestStreamInsert[]): Promise<void> {
    if (streams.length === 0) return
    await db.query(sql`
      INSERT INTO streams (
        id, workspace_id, type, visibility, display_name, root_stream_id, parent_stream_id, parent_anchor_id, created_by
      )
      SELECT s.id, ${workspaceId}, s.type, s.visibility, s.display_name, s.root_stream_id, s.parent_stream_id,
             s.parent_anchor_id, s.created_by
      FROM unnest(
        ${streams.map((stream) => stream.id)}::text[],
        ${streams.map((stream) => stream.type)}::text[],
        ${streams.map((stream) => stream.visibility)}::text[],
        ${streams.map((stream) => stream.displayName)}::text[],
        ${streams.map((stream) => stream.rootStreamId)}::text[],
        ${streams.map((stream) => stream.parentStreamId)}::text[],
        ${streams.map((stream) => stream.parentAnchorId)}::text[],
        ${streams.map((stream) => stream.createdBy)}::text[]
      ) AS s(id, type, visibility, display_name, root_stream_id, parent_stream_id, parent_anchor_id, created_by)
    `)
  },

  /** A container's threads take its visibility with it. */
  async updateContainers(
    db: Querier,
    workspaceId: string,
    containers: Array<{ id: string; displayName: string | null; visibility: Visibility }>
  ): Promise<void> {
    if (containers.length === 0) return
    await db.query(sql`
      UPDATE streams s
      SET display_name = CASE WHEN s.id = u.id THEN u.display_name ELSE s.display_name END,
          visibility = u.visibility
      FROM unnest(
        ${containers.map((container) => container.id)}::text[],
        ${containers.map((container) => container.displayName)}::text[],
        ${containers.map((container) => container.visibility)}::text[]
      ) AS u(id, display_name, visibility)
      WHERE s.workspace_id = ${workspaceId} AND (s.id = u.id OR s.root_stream_id = u.id)
    `)
  },

  /**
   * Makes each container's members exactly its snapshot. A deactivated user stays a member: their key is refused, and
   * their memberships are what they read again once reactivated.
   */
  async replaceMembers(
    db: Querier,
    workspaceId: string,
    snapshots: Array<{ streamId: string; memberIds: string[] }>
  ): Promise<void> {
    if (snapshots.length === 0) return
    const pairs = snapshots.flatMap((snapshot) => snapshot.memberIds.map((memberId) => [snapshot.streamId, memberId]))
    const streamIds = pairs.map(([streamId]) => streamId!)
    const memberIds = pairs.map(([, memberId]) => memberId!)
    await db.query(sql`
      INSERT INTO stream_members (workspace_id, stream_id, member_id)
      SELECT ${workspaceId}, m.stream_id, m.member_id
      FROM unnest(${streamIds}::text[], ${memberIds}::text[]) AS m(stream_id, member_id)
      ON CONFLICT DO NOTHING
    `)
    await db.query(sql`
      DELETE FROM stream_members
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${snapshots.map((snapshot) => snapshot.streamId)}::text[])
        AND (stream_id, member_id) NOT IN (SELECT * FROM unnest(${streamIds}::text[], ${memberIds}::text[]))
    `)
  },

  /** `<streamId>:<sequence>` → the message holding that position. */
  async findMessagesAtSequences(
    db: Querier,
    workspaceId: string,
    positions: Array<{ streamId: string; sequence: number }>
  ): Promise<Map<string, string>> {
    if (positions.length === 0) return new Map()
    const result = await db.query<{ stream_id: string; sequence: string; id: string }>(sql`
      SELECT m.stream_id, m.sequence, m.id
      FROM messages m
      JOIN unnest(
        ${positions.map((position) => position.streamId)}::text[],
        ${positions.map((position) => position.sequence)}::bigint[]
      ) AS p(stream_id, sequence) ON m.stream_id = p.stream_id AND m.sequence = p.sequence
      WHERE m.workspace_id = ${workspaceId}
    `)
    return new Map(result.rows.map((row) => [`${row.stream_id}:${row.sequence}`, row.id]))
  },

  async insertMessages(db: Querier, workspaceId: string, messages: IngestMessageInsert[]): Promise<void> {
    if (messages.length === 0) return
    await db.query(sql`
      INSERT INTO messages (
        id, workspace_id, stream_id, sequence, author_id, author_type, content_json, content_markdown,
        search_config, edited_at, created_at
      )
      SELECT m.id, ${workspaceId}, m.stream_id, m.sequence, m.author_id, ${AuthorTypes.USER}, m.content_json,
             m.content_markdown, m.search_config, m.edited_at, m.created_at
      FROM unnest(
        ${messages.map((message) => message.id)}::text[],
        ${messages.map((message) => message.streamId)}::text[],
        ${messages.map((message) => message.sequence)}::bigint[],
        ${messages.map((message) => message.authorId)}::text[],
        ${messages.map((message) => JSON.stringify(message.contentJson))}::jsonb[],
        ${messages.map((message) => message.contentMarkdown)}::text[],
        ${messages.map((message) => detectSearchConfig(message.contentMarkdown))}::text[],
        ${messages.map((message) => message.editedAt)}::timestamptz[],
        ${messages.map((message) => message.createdAt)}::timestamptz[]
      ) AS m(id, stream_id, sequence, author_id, content_json, content_markdown, search_config, edited_at, created_at)
    `)
  },

  async updateMessages(db: Querier, workspaceId: string, messages: IngestMessageUpdate[]): Promise<void> {
    if (messages.length === 0) return
    await db.query(sql`
      UPDATE messages m
      SET content_json = u.content_json, content_markdown = u.content_markdown, search_config = u.search_config,
          edited_at = u.edited_at,
          revision = m.revision + CASE
            WHEN m.content_json IS DISTINCT FROM u.content_json OR m.content_markdown IS DISTINCT FROM u.content_markdown
            THEN 1 ELSE 0
          END
      FROM unnest(
        ${messages.map((message) => message.id)}::text[],
        ${messages.map((message) => JSON.stringify(message.contentJson))}::jsonb[],
        ${messages.map((message) => message.contentMarkdown)}::text[],
        ${messages.map((message) => detectSearchConfig(message.contentMarkdown))}::text[],
        ${messages.map((message) => message.editedAt)}::timestamptz[]
      ) AS u(id, content_json, content_markdown, search_config, edited_at)
      WHERE m.workspace_id = ${workspaceId} AND m.id = u.id
    `)
  },

  /** A delete wipes the message's text and embedding; `search_vector` is generated from the text, so it empties too. */
  async markMessagesDeleted(
    db: Querier,
    workspaceId: string,
    deletions: Array<{ id: string; deletedAt: string }>
  ): Promise<void> {
    if (deletions.length === 0) return
    await db.query(sql`
      UPDATE messages m
      SET deleted_at = u.deleted_at, revision = m.revision + 1,
          content_json = ${JSON.stringify(DELETED_MESSAGE_CONTENT.contentJson)}::jsonb,
          content_markdown = ${DELETED_MESSAGE_CONTENT.contentMarkdown},
          embedding = NULL, embedding_source_hash = NULL
      FROM unnest(
        ${deletions.map((deletion) => deletion.id)}::text[],
        ${deletions.map((deletion) => deletion.deletedAt)}::timestamptz[]
      ) AS u(id, deleted_at)
      WHERE m.workspace_id = ${workspaceId} AND m.id = u.id AND m.deleted_at IS NULL
    `)
  },

  /** Empties the text the `message:created` events of deleted messages carry; the events themselves stay. */
  async scrubDeletedMessageEvents(db: Querier, workspaceId: string, messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return
    await db.query(sql`
      UPDATE outbox
      SET payload = jsonb_set(
        jsonb_set(payload, '{event,payload,contentMarkdown}', to_jsonb(${DELETED_MESSAGE_CONTENT.contentMarkdown}::text)),
        '{event,payload,contentJson}', ${JSON.stringify(DELETED_MESSAGE_CONTENT.contentJson)}::jsonb
      )
      WHERE event_type = 'message:created' AND payload->>'workspaceId' = ${workspaceId}
        AND payload->'event'->'payload'->>'messageId' = ANY(${messageIds}::text[])
    `)
  },

  /** Threa's count: a thread's undeleted replies. Streams that are not threads are left alone. */
  async refreshReplyCounts(db: Querier, workspaceId: string, streamIds: string[]): Promise<void> {
    if (streamIds.length === 0) return
    await db.query(sql`
      UPDATE streams t
      SET reply_count = (
        SELECT count(*) FROM messages m
        WHERE m.workspace_id = t.workspace_id AND m.stream_id = t.id AND m.deleted_at IS NULL
      )
      WHERE t.workspace_id = ${workspaceId} AND t.type = 'thread' AND t.id = ANY(${streamIds})
    `)
  },
}
