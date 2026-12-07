import type { Querier } from "../../db"
import { sql } from "../../db"
import {
  AGENT_SESSION_EVENT_TYPES,
  AUTHOR_SCOPED_EVENT_TYPES,
  isTimelineBroadcastEventType,
  type AgentSessionRerunContext,
  type AuthorType,
  type EventType,
} from "@threahq/types"

export const EVENTS_DEFAULT_LIMIT = 50

interface StreamEventRow {
  id: string
  stream_id: string
  sequence: string // bigint comes as string from pg
  broadcast_sequence: string | null
  event_type: string
  payload: unknown
  actor_id: string | null
  actor_type: string | null
  created_at: Date
}

interface AgentSessionRerunContextRow {
  session_id: string
  rerun_context: unknown
}

export interface StreamEvent {
  id: string
  streamId: string
  sequence: bigint
  /**
   * Dense per-stream counter over TIMELINE_BROADCAST_EVENT_TYPES only —
   * the events every member receives as appended timeline rows. Unlike
   * `sequence` (which all event types consume, including author-scoped
   * command events), a viewer's broadcast chain has no legitimate holes,
   * so clients can treat a missing number as a real gap (INV-61).
   * `null` for non-broadcast event types.
   */
  broadcastSequence: bigint | null
  eventType: EventType
  payload: unknown
  actorId: string | null
  actorType: AuthorType | null
  createdAt: Date
}

export interface InsertEventParams {
  id: string
  workspaceId: string
  streamId: string
  eventType: EventType
  payload: unknown
  actorId?: string
  actorType?: AuthorType
  /**
   * Override the row's `created_at`. Defaults to DB `NOW()` when omitted.
   * Used by the move flow to give a single timestamp to source + destination
   * tombstones and to per-message `movedFrom` provenance, so all three
   * surfaces render the same "X moved messages 2m ago" time.
   */
  createdAt?: Date
}

export interface MoveEventSequenceUpdate {
  messageId: string
  sequence: bigint
  broadcastSequence: bigint
}

export interface MoveEventIdSequenceUpdate {
  eventId: string
  sequence: bigint
  broadcastSequence: bigint
}

function mapRowToEvent(row: StreamEventRow): StreamEvent {
  return {
    id: row.id,
    streamId: row.stream_id,
    sequence: BigInt(row.sequence),
    broadcastSequence: row.broadcast_sequence === null ? null : BigInt(row.broadcast_sequence),
    eventType: row.event_type as EventType,
    payload: row.payload,
    actorId: row.actor_id,
    actorType: row.actor_type as AuthorType | null,
    createdAt: row.created_at,
  }
}

function parseAgentSessionRerunContext(value: unknown): AgentSessionRerunContext | null {
  if (!value || typeof value !== "object") return null
  const ctx = value as Record<string, unknown>
  if (ctx.cause !== "invoking_message_edited" && ctx.cause !== "referenced_message_edited") return null
  if (typeof ctx.editedMessageId !== "string") return null
  return {
    cause: ctx.cause,
    editedMessageId: ctx.editedMessageId,
    editedMessageRevision:
      typeof ctx.editedMessageRevision === "number" && Number.isInteger(ctx.editedMessageRevision)
        ? ctx.editedMessageRevision
        : null,
    editedMessageBefore: typeof ctx.editedMessageBefore === "string" ? ctx.editedMessageBefore : null,
    editedMessageAfter: typeof ctx.editedMessageAfter === "string" ? ctx.editedMessageAfter : null,
  }
}

export const StreamEventRepository = {
  /**
   * Atomically bump the stream's global counter by `total`, its dense
   * broadcast counter (INV-61) by `broadcast`, and its message ordinal by
   * `messages` in one upsert, returning the first value of each allocated
   * range. A single statement keeps the counters race-safe under concurrent
   * writers (INV-20) — the broadcast order always matches the global order
   * because both ranges are claimed together.
   */
  async allocateSequences(
    db: Querier,
    workspaceId: string,
    streamId: string,
    counts: { total: number; broadcast: number; messages: number }
  ): Promise<{ firstSequence: bigint; firstBroadcastSequence: bigint }> {
    const { total, broadcast, messages } = counts
    const result = await db.query<{ first_sequence: string; first_broadcast_sequence: string }>(sql`
      INSERT INTO stream_sequences (workspace_id, stream_id, next_sequence, next_broadcast_sequence, message_ordinal)
      VALUES (${workspaceId}, ${streamId}, ${total + 1}, ${broadcast + 1}, ${messages})
      ON CONFLICT (workspace_id, stream_id) DO UPDATE
        SET next_sequence = stream_sequences.next_sequence + ${total},
            next_broadcast_sequence = stream_sequences.next_broadcast_sequence + ${broadcast},
            message_ordinal = stream_sequences.message_ordinal + ${messages}
      RETURNING next_sequence - ${total} AS first_sequence,
                next_broadcast_sequence - ${broadcast} AS first_broadcast_sequence
    `)
    return {
      firstSequence: BigInt(result.rows[0].first_sequence),
      firstBroadcastSequence: BigInt(result.rows[0].first_broadcast_sequence),
    }
  },

  /** The source side of a move: lowers the stream's message ordinal by the `count` message_created events that left it. */
  async removeFromMessageOrdinal(db: Querier, workspaceId: string, streamId: string, count: number): Promise<void> {
    await db.query(sql`
      UPDATE stream_sequences
      SET message_ordinal = message_ordinal - ${count}
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
    `)
  },

  /**
   * Set a stream's message ordinal to its message_created count, returning
   * whether it changed. Run in a transaction. Every writer of a stream's
   * message_created set holds its sequence row, so locking the row before the
   * counting statement makes the count exact against concurrent writers.
   */
  async recountMessageOrdinal(db: Querier, workspaceId: string, streamId: string): Promise<boolean> {
    await db.query(sql`
      SELECT 1 FROM stream_sequences
      WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}
      FOR UPDATE
    `)
    const result = await db.query(sql`
      UPDATE stream_sequences q
      SET message_ordinal = c.count
      FROM (
        SELECT COUNT(*)::int AS count FROM stream_events
        WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId} AND event_type = 'message_created'
      ) c
      WHERE q.workspace_id = ${workspaceId} AND q.stream_id = ${streamId}
        AND q.message_ordinal IS DISTINCT FROM c.count
    `)
    return (result.rowCount ?? 0) > 0
  },

  /**
   * Allocate `total` (sequence, broadcastSequence) pairs for events that are
   * all broadcast timeline types — used by the move flow when relocating
   * message/agent-session events into a destination stream. `messages` of
   * them are message_created events, added to the stream's message ordinal.
   */
  async getNextSequencePairs(
    db: Querier,
    workspaceId: string,
    streamId: string,
    counts: { total: number; messages: number }
  ): Promise<Array<{ sequence: bigint; broadcastSequence: bigint }>> {
    const { total, messages } = counts
    if (total <= 0) return []
    const { firstSequence, firstBroadcastSequence } = await this.allocateSequences(db, workspaceId, streamId, {
      total,
      broadcast: total,
      messages,
    })
    return Array.from({ length: total }, (_, i) => ({
      sequence: firstSequence + BigInt(i),
      broadcastSequence: firstBroadcastSequence + BigInt(i),
    }))
  },

  async insert(db: Querier, params: InsertEventParams): Promise<StreamEvent> {
    const isBroadcast = isTimelineBroadcastEventType(params.eventType)
    const { firstSequence, firstBroadcastSequence } = await this.allocateSequences(
      db,
      params.workspaceId,
      params.streamId,
      {
        total: 1,
        broadcast: isBroadcast ? 1 : 0,
        messages: params.eventType === "message_created" ? 1 : 0,
      }
    )
    const broadcastSequence = isBroadcast ? firstBroadcastSequence : null
    const createdAt = params.createdAt ?? new Date()

    const result = await db.query<StreamEventRow>(sql`
      INSERT INTO stream_events (id, workspace_id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at)
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.streamId},
        ${firstSequence.toString()},
        ${broadcastSequence === null ? null : broadcastSequence.toString()},
        ${params.eventType},
        ${JSON.stringify(params.payload)},
        ${params.actorId ?? null},
        ${params.actorType ?? null},
        ${createdAt}
      )
      RETURNING id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
    `)
    return mapRowToEvent(result.rows[0])
  },

  async insertMany(db: Querier, paramsList: InsertEventParams[]): Promise<StreamEvent[]> {
    if (paramsList.length === 0) return []
    const { streamId, workspaceId } = paramsList[0]
    if (paramsList.some((p) => p.streamId !== streamId || p.workspaceId !== workspaceId)) {
      throw new Error("insertMany requires all events to belong to the same stream and workspace")
    }
    const broadcastFlags = paramsList.map((p) => isTimelineBroadcastEventType(p.eventType))
    const broadcastCount = broadcastFlags.filter(Boolean).length
    const { firstSequence, firstBroadcastSequence } = await this.allocateSequences(db, workspaceId, streamId, {
      total: paramsList.length,
      broadcast: broadcastCount,
      messages: paramsList.filter((p) => p.eventType === "message_created").length,
    })

    // Broadcast slots are handed out in list order so the broadcast chain's
    // order always matches the global sequence order.
    let broadcastOffset = 0n
    const broadcastSeqs = broadcastFlags.map((isBroadcast) => {
      if (!isBroadcast) return null
      const value = firstBroadcastSequence + broadcastOffset
      broadcastOffset += 1n
      return value.toString()
    })

    const ids = paramsList.map((p) => p.id)
    const workspaceIds = paramsList.map(() => workspaceId)
    const streamIds = paramsList.map(() => streamId)
    const seqs = paramsList.map((_, i) => (firstSequence + BigInt(i)).toString())
    const eventTypes = paramsList.map((p) => p.eventType)
    const payloads = paramsList.map((p) => JSON.stringify(p.payload))
    const actorIds = paramsList.map((p) => p.actorId ?? null)
    const actorTypes = paramsList.map((p) => p.actorType ?? null)

    const result = await db.query<StreamEventRow>(
      `INSERT INTO stream_events (id, workspace_id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::bigint[], $6::text[], $7::jsonb[], $8::text[], $9::text[])
       RETURNING id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at`,
      [ids, workspaceIds, streamIds, seqs, broadcastSeqs, eventTypes, payloads, actorIds, actorTypes]
    )
    return result.rows.map(mapRowToEvent)
  },

  async listPreviewWindows(
    db: Querier,
    workspaceId: string,
    streamIds: string[],
    viewerId: string
  ): Promise<Map<string, { events: StreamEvent[]; hasOlderEvents: boolean; latestSequence: bigint | null }>> {
    const projectionPatchTypes: EventType[] = [
      "message_edited",
      "message_deleted",
      "reaction_added",
      "reaction_removed",
    ]
    const windows = new Map<string, { events: StreamEvent[]; hasOlderEvents: boolean; latestSequence: bigint | null }>()
    if (streamIds.length === 0) return windows
    const result = await db.query<StreamEventRow & { requested_stream_id: string; latest_sequence: string | null }>(sql`
      SELECT requested.stream_id AS requested_stream_id, head.sequence AS latest_sequence, event_window.*
      FROM unnest(${streamIds}::text[]) AS requested(stream_id)
      LEFT JOIN LATERAL (
        SELECT sequence FROM stream_events
        WHERE workspace_id = ${workspaceId} AND stream_id = requested.stream_id
        ORDER BY sequence DESC LIMIT 1
      ) head ON TRUE
      LEFT JOIN LATERAL (
        SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
        FROM stream_events
        WHERE workspace_id = ${workspaceId} AND stream_id = requested.stream_id
          AND (event_type != ALL(${AUTHOR_SCOPED_EVENT_TYPES}::text[]) OR actor_id = ${viewerId})
          AND event_type != ALL(${projectionPatchTypes}::text[])
        ORDER BY sequence DESC LIMIT ${EVENTS_DEFAULT_LIMIT + 1}
      ) event_window ON TRUE
      ORDER BY requested.stream_id, event_window.sequence DESC
    `)
    for (const row of result.rows) {
      let window = windows.get(row.requested_stream_id)
      if (!window) {
        window = {
          events: [],
          hasOlderEvents: false,
          latestSequence: row.latest_sequence === null ? null : BigInt(row.latest_sequence),
        }
        windows.set(row.requested_stream_id, window)
      }
      if (row.id === null) continue
      if (window.events.length === EVENTS_DEFAULT_LIMIT) window.hasOlderEvents = true
      else window.events.push(mapRowToEvent(row))
    }
    for (const window of windows.values()) window.events.reverse()
    return windows
  },

  /** Each stream's latest allocated event sequence. A stream that never had an event is absent. */
  async listHeadSequences(db: Querier, workspaceId: string, streamIds: string[]): Promise<Map<string, bigint>> {
    if (streamIds.length === 0) return new Map()
    const result = await db.query<{ stream_id: string; head: string }>(sql`
      SELECT q.stream_id, q.next_sequence - 1 AS head
      FROM stream_sequences q
      WHERE q.workspace_id = ${workspaceId} AND q.stream_id = ANY(${streamIds})
    `)
    return new Map(result.rows.map((row) => [row.stream_id, BigInt(row.head)]))
  },

  async list(
    db: Querier,
    workspaceId: string,
    streamId: string,
    filters?: {
      types?: EventType[]
      afterSequence?: bigint
      beforeSequence?: bigint
      limit?: number
      viewerId?: string
      /** Only this actor's events. */
      actorId?: string
    }
  ): Promise<StreamEvent[]> {
    const limit = filters?.limit ?? EVENTS_DEFAULT_LIMIT
    const types = filters?.types
    const viewerId = filters?.viewerId
    const afterSequence = filters?.afterSequence
    const beforeSequence = filters?.beforeSequence

    // Author-scoped events (command lifecycle, aside anchors) are actor-only:
    // when viewerId is set, hide other actors' rows. Without viewerId, all
    // events return (internal callers).
    const conditions: string[] = []
    const params: unknown[] = [workspaceId, streamId]
    let paramIndex = 3

    if (afterSequence !== undefined) {
      conditions.push(`sequence > $${paramIndex}`)
      params.push(afterSequence.toString())
      paramIndex++
    }

    if (beforeSequence !== undefined) {
      conditions.push(`sequence < $${paramIndex}`)
      params.push(beforeSequence.toString())
      paramIndex++
    }

    if (types && types.length > 0) {
      conditions.push(`event_type = ANY($${paramIndex})`)
      params.push(types)
      paramIndex++
    }

    if (filters?.actorId) {
      conditions.push(`actor_id = $${paramIndex}`)
      params.push(filters.actorId)
      paramIndex++
    }

    if (viewerId) {
      conditions.push(`(event_type != ALL($${paramIndex}) OR actor_id = $${paramIndex + 1})`)
      params.push(AUTHOR_SCOPED_EVENT_TYPES)
      params.push(viewerId)
      paramIndex += 2
    }

    // afterSequence → paginate forward (ASC)
    // beforeSequence → paginate backward (DESC, then reverse for chronological)
    // neither → get most recent N events (DESC, then reverse)
    const orderDirection = afterSequence !== undefined ? "ASC" : "DESC"

    const query = `
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = $1
        AND stream_id = $2
        ${conditions.map((condition) => `AND ${condition}`).join("\n        ")}
      ORDER BY sequence ${orderDirection}
      LIMIT $${paramIndex}
    `
    params.push(limit)

    const result = await db.query<StreamEventRow>(query, params)
    const events = result.rows.map(mapRowToEvent)

    // When fetching DESC (most recent or before cursor), reverse to chronological order
    return afterSequence !== undefined ? events : events.reverse()
  },

  /**
   * Fetch events surrounding a target event for jump-to-message.
   * Returns events centered around the target's sequence, plus boundary flags.
   */
  async listAround(
    db: Querier,
    workspaceId: string,
    streamId: string,
    targetSequence: bigint,
    options?: { limit?: number; viewerId?: string }
  ): Promise<{ events: StreamEvent[]; hasOlder: boolean; hasNewer: boolean }> {
    // Ensure at least 2 so probe-trimming doesn't consume the target event
    const total = Math.max(options?.limit ?? EVENTS_DEFAULT_LIMIT, 2)
    const half = Math.floor(total / 2)

    // Fetch older (including target) and newer sequentially on the provided connection.
    // Using the explicit name avoids a broken `this` binding if the method is destructured.
    const olderEvents = await StreamEventRepository.list(db, workspaceId, streamId, {
      beforeSequence: targetSequence + 1n,
      limit: half + 1,
      viewerId: options?.viewerId,
    })
    const newerEvents = await StreamEventRepository.list(db, workspaceId, streamId, {
      afterSequence: targetSequence,
      limit: half + 1,
      viewerId: options?.viewerId,
    })

    const hasOlder = olderEvents.length > half
    const hasNewer = newerEvents.length > half

    // olderEvents is ASC-sorted: [0] is the oldest (probe), [half] is the target.
    // newerEvents is ASC-sorted: [half] is the newest (probe).
    const trimmedOlder = hasOlder ? olderEvents.slice(1) : olderEvents
    const trimmedNewer = hasNewer ? newerEvents.slice(0, half) : newerEvents

    const eventMap = new Map<string, StreamEvent>()
    for (const e of [...trimmedOlder, ...trimmedNewer]) {
      eventMap.set(e.id, e)
    }

    const events = Array.from(eventMap.values()).sort((a, b) => {
      if (a.sequence < b.sequence) return -1
      if (a.sequence > b.sequence) return 1
      return 0
    })

    return { events, hasOlder, hasNewer }
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<StreamEvent | null> {
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND id = ${id}
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  async findCommandTerminal(
    db: Querier,
    workspaceId: string,
    streamId: string,
    commandId: string
  ): Promise<StreamEvent | null> {
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type IN ('command_completed', 'command_failed')
        AND payload->>'commandId' = ${commandId}
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  /**
   * The anchor for a jump-to-date: the first message row (`message_created` /
   * `companion_response`) created at or after `date`, or — when the date is
   * past the stream's last message — the last message before it, so a jump
   * into the future lands on the latest message. Null only for a stream with
   * no messages. Each branch is ordered by `created_at` then `sequence` so a
   * timestamp tie resolves deterministically; both are backed by the
   * `(stream_id, created_at)` index.
   */
  async findDateJumpAnchor(
    db: Querier,
    workspaceId: string,
    streamId: string,
    date: Date
  ): Promise<StreamEvent | null> {
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM (
        (
          SELECT *, 0 AS side
          FROM stream_events
          WHERE workspace_id = ${workspaceId}
            AND stream_id = ${streamId}
            AND event_type IN ('message_created', 'companion_response')
            AND created_at >= ${date}
          ORDER BY created_at ASC, sequence ASC
          LIMIT 1
        )
        UNION ALL
        (
          SELECT *, 1 AS side
          FROM stream_events
          WHERE workspace_id = ${workspaceId}
            AND stream_id = ${streamId}
            AND event_type IN ('message_created', 'companion_response')
            AND created_at < ${date}
          ORDER BY created_at DESC, sequence DESC
          LIMIT 1
        )
      ) candidates
      ORDER BY side
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  /** Find the message_created event for a given message ID within a stream. */
  async findByMessageId(
    db: Querier,
    workspaceId: string,
    streamId: string,
    messageId: string
  ): Promise<StreamEvent | null> {
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND payload->>'messageId' = ${messageId}
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  async findLatestReactionEvent(
    db: Querier,
    workspaceId: string,
    streamId: string,
    reaction: { messageId: string; emoji: string; userId: string }
  ): Promise<StreamEvent | null> {
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type IN ('reaction_added', 'reaction_removed')
        AND payload->>'messageId' = ${reaction.messageId}
        AND payload->>'emoji' = ${reaction.emoji}
        AND payload->>'userId' = ${reaction.userId}
      ORDER BY sequence DESC
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  /**
   * The lowest-sequence `message_created` event among `messageIds` in a stream —
   * the earliest affected message for a conversation mark-unread regress. Null
   * when none of the ids resolve to a message event in the stream.
   */
  async findEarliestMessageEvent(
    db: Querier,
    workspaceId: string,
    streamId: string,
    messageIds: string[]
  ): Promise<StreamEvent | null> {
    if (messageIds.length === 0) return null
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND payload->>'messageId' = ANY(${messageIds}::text[])
      ORDER BY sequence ASC
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  /**
   * The message_created event immediately before `sequence` in viewer order.
   * Used as the read pointer for "mark unread" — set the membership here so the
   * message at `sequence` and everything after it count as unread. Returns null
   * when `sequence` is the stream's first message (nothing precedes it, so the
   * pointer becomes "nothing read").
   */
  async findPreviousMessageEvent(
    db: Querier,
    workspaceId: string,
    streamId: string,
    sequence: bigint
  ): Promise<StreamEvent | null> {
    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND sequence < ${sequence.toString()}
      ORDER BY sequence DESC
      LIMIT 1
    `)
    return result.rows[0] ? mapRowToEvent(result.rows[0]) : null
  },

  async findMessageCreatedByMessageIdsForUpdate(
    db: Querier,
    workspaceId: string,
    streamId: string,
    messageIds: string[]
  ): Promise<StreamEvent[]> {
    if (messageIds.length === 0) return []

    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND payload->>'messageId' = ANY(${messageIds})
      ORDER BY sequence ASC
      FOR UPDATE
    `)
    return result.rows.map(mapRowToEvent)
  },

  async moveMessageCreatedEvents(
    db: Querier,
    workspaceId: string,
    params: {
      sourceStreamId: string
      destinationStreamId: string
      updates: MoveEventSequenceUpdate[]
      /**
       * Stamps `movedFrom: { sourceStreamId, sourceStreamSlug,
       * sourceStreamDisplayName, movedAt, movedBy, movedByType,
       * moveTombstoneId }` onto each relocated `message_created` payload
       * so the destination timeline can render a per-message origin badge
       * without a join, and so the badge's context-menu can open the
       * drill-in drawer keyed off the destination tombstone's event id.
       * Uses jsonb concat (`||`) so re-moves overwrite the previous
       * provenance — we surface the most recent origin, not a chain.
       *
       * `sourceStreamId` is reused from the top-level param (they're
       * always equal, this helper rejects mixed sources implicitly) so
       * there's only one source-of-truth on the wire.
       */
      movedFrom: {
        sourceStreamSlug: string | null
        sourceStreamDisplayName: string | null
        movedAt: string
        movedBy: string
        movedByType: string
        moveTombstoneId: string
      }
    }
  ): Promise<StreamEvent[]> {
    if (params.updates.length === 0) return []

    const messageIds = params.updates.map((update) => update.messageId)
    const sequences = params.updates.map((update) => update.sequence.toString())
    const broadcastSequences = params.updates.map((update) => update.broadcastSequence.toString())

    const result = await db.query<StreamEventRow>(
      `UPDATE stream_events e
       SET stream_id = $1,
           sequence = updates.new_sequence,
           broadcast_sequence = updates.new_broadcast_sequence,
           payload = e.payload || jsonb_build_object(
             'movedFrom', jsonb_build_object(
               'sourceStreamId', $5::text,
               'sourceStreamSlug', $6::text,
               'sourceStreamDisplayName', $7::text,
               'movedAt', $8::text,
               'movedBy', $9::text,
               'movedByType', $10::text,
               'moveTombstoneId', $11::text
             )
           )
       FROM (
         SELECT * FROM unnest($2::text[], $3::bigint[], $4::bigint[]) AS u(message_id, new_sequence, new_broadcast_sequence)
       ) updates
       WHERE e.workspace_id = $12
         AND e.stream_id = $5
         AND e.event_type = 'message_created'
         AND e.payload->>'messageId' = updates.message_id
       RETURNING id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at`,
      [
        params.destinationStreamId,
        messageIds,
        sequences,
        broadcastSequences,
        params.sourceStreamId,
        params.movedFrom.sourceStreamSlug,
        params.movedFrom.sourceStreamDisplayName,
        params.movedFrom.movedAt,
        params.movedFrom.movedBy,
        params.movedFrom.movedByType,
        params.movedFrom.moveTombstoneId,
        workspaceId,
      ]
    )
    return result.rows.map(mapRowToEvent)
  },

  async findAgentSessionEventsBySessionIdsForUpdate(
    db: Querier,
    workspaceId: string,
    streamId: string,
    sessionIds: string[]
  ): Promise<StreamEvent[]> {
    if (sessionIds.length === 0) return []

    const result = await db.query<StreamEventRow>(sql`
      SELECT id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = ANY(${[...AGENT_SESSION_EVENT_TYPES]})
        AND payload->>'sessionId' = ANY(${sessionIds})
      ORDER BY sequence ASC
      FOR UPDATE
    `)
    return result.rows.map(mapRowToEvent)
  },

  async moveEventsById(
    db: Querier,
    workspaceId: string,
    params: { sourceStreamId: string; destinationStreamId: string; updates: MoveEventIdSequenceUpdate[] }
  ): Promise<StreamEvent[]> {
    if (params.updates.length === 0) return []

    const eventIds = params.updates.map((update) => update.eventId)
    const sequences = params.updates.map((update) => update.sequence.toString())
    const broadcastSequences = params.updates.map((update) => update.broadcastSequence.toString())

    const result = await db.query<StreamEventRow>(
      `UPDATE stream_events e
       SET stream_id = $1, sequence = updates.new_sequence, broadcast_sequence = updates.new_broadcast_sequence
       FROM (
         SELECT * FROM unnest($2::text[], $3::bigint[], $4::bigint[]) AS u(event_id, new_sequence, new_broadcast_sequence)
       ) updates
       WHERE e.workspace_id = $6
         AND e.stream_id = $5
         AND e.id = updates.event_id
       RETURNING id, stream_id, sequence, broadcast_sequence, event_type, payload, actor_id, actor_type, created_at`,
      [params.destinationStreamId, eventIds, sequences, broadcastSequences, params.sourceStreamId, workspaceId]
    )
    return result.rows.map(mapRowToEvent)
  },

  async getLatestSequence(db: Querier, workspaceId: string, streamId: string): Promise<bigint | null> {
    const result = await db.query<{ sequence: string }>(sql`
      SELECT sequence FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
      ORDER BY sequence DESC
      LIMIT 1
    `)
    return result.rows[0] ? BigInt(result.rows[0].sequence) : null
  },

  /**
   * The most recent USER message that arrived strictly after `afterSequence`,
   * with its id and sequence — or null if none. Used by the enclave catch-up on
   * session completion: it dispatches a follow-up turn for the latest message a
   * just-finished turn never saw (the enclave mirror of `checkForUnseenMessages`).
   * USER-only, so a persona reply never re-triggers the follow-up.
   */
  async getLatestUnseenUserMessage(
    db: Querier,
    workspaceId: string,
    streamId: string,
    afterSequence: bigint
  ): Promise<{ messageId: string; authorId: string; sequence: bigint } | null> {
    const result = await db.query<{ message_id: string; actor_id: string; sequence: string }>(sql`
      SELECT payload->>'messageId' AS message_id, actor_id, sequence
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND actor_type = 'user'
        AND sequence > ${afterSequence.toString()}
        AND payload->>'messageId' IS NOT NULL
        AND actor_id IS NOT NULL
      ORDER BY sequence DESC
      LIMIT 1
    `)
    const row = result.rows[0]
    return row ? { messageId: row.message_id, authorId: row.actor_id, sequence: BigInt(row.sequence) } : null
  },

  /**
   * The sequence of a message's `message_created` event, or null if it has none
   * (deleted, or never a message event). The enclave uses the trigger's sequence
   * as the "seen up to here" boundary on completion — the enclave was given
   * history up to its trigger and nothing after it.
   */
  async getMessageSequence(
    db: Querier,
    workspaceId: string,
    streamId: string,
    messageId: string
  ): Promise<bigint | null> {
    const result = await db.query<{ sequence: string }>(sql`
      SELECT sequence FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND payload->>'messageId' = ${messageId}
      LIMIT 1
    `)
    return result.rows[0] ? BigInt(result.rows[0].sequence) : null
  },

  /**
   * List message IDs emitted by a specific agent session.
   * Uses message_created event payload.sessionId to include messages sent before
   * session completion (when agent_sessions.sent_message_ids may still be empty).
   */
  async listMessageIdsBySession(
    db: Querier,
    workspaceId: string,
    streamId: string,
    sessionId: string
  ): Promise<string[]> {
    const result = await db.query<{ message_id: string }>(sql`
      SELECT payload->>'messageId' AS message_id
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'message_created'
        AND payload->>'sessionId' = ${sessionId}
        AND payload->>'messageId' IS NOT NULL
      ORDER BY sequence ASC
    `)
    return result.rows.map((row) => row.message_id)
  },

  async listRerunContextBySessionIds(
    db: Querier,
    workspaceId: string,
    streamId: string,
    sessionIds: string[]
  ): Promise<Map<string, AgentSessionRerunContext>> {
    if (sessionIds.length === 0) return new Map()

    const result = await db.query<AgentSessionRerunContextRow>(sql`
      SELECT
        payload->>'sessionId' AS session_id,
        payload->'rerunContext' AS rerun_context
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ${streamId}
        AND event_type = 'agent_session:started'
        AND payload->>'sessionId' = ANY(${sessionIds}::text[])
    `)

    const map = new Map<string, AgentSessionRerunContext>()
    for (const row of result.rows) {
      const rerunContext = parseAgentSessionRerunContext(row.rerun_context)
      if (!rerunContext) continue
      map.set(row.session_id, rerunContext)
    }
    return map
  },

  /**
   * Count message_created events for multiple streams.
   * Returns a map of streamId -> message count
   */
  async countMessagesByStreamBatch(
    db: Querier,
    workspaceId: string,
    streamIds: string[]
  ): Promise<Map<string, number>> {
    if (streamIds.length === 0) return new Map()

    const result = await db.query<{ stream_id: string; count: string }>(sql`
      SELECT stream_id, COUNT(*)::text AS count
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds})
        AND event_type = 'message_created'
      GROUP BY stream_id
    `)

    const map = new Map<string, number>()
    for (const row of result.rows) {
      map.set(row.stream_id, parseInt(row.count, 10))
    }
    return map
  },

  /**
   * Count unread and total message_created events per stream for a user.
   * Unread = events with sequence > lastReadEventId's sequence.
   * If lastReadEventId is null, all messages in that stream are unread.
   * Total is the stream's stored message ordinal, read in the same statement
   * as the unread count — clients derive unread as latestOrdinal -
   * lastReadOrdinal from absolute counter payloads, and this total seeds that
   * baseline at bootstrap. A stream without a sequence row has no events.
   */
  async countUnreadByStreamBatch(
    db: Querier,
    workspaceId: string,
    memberships: Array<{ streamId: string; memberId: string; lastReadEventId: string | null }>
  ): Promise<Map<string, { unreadCount: number; totalCount: number }>> {
    if (memberships.length === 0) return new Map()

    const streamIds = memberships.map((m) => m.streamId)
    const memberIds = memberships.map((m) => m.memberId)
    const lastReadEventIds = memberships.map((m) => m.lastReadEventId)

    // Effective unread = messages above the watermark − the sparse overlay count
    // (individually-read messages above the watermark). The overlay invariant
    // keeps those rows strictly above the watermark, so the two sets are disjoint
    // and the subtraction can't go negative; GREATEST guards a torn read anyway.
    const result = await db.query<{ stream_id: string; unread_count: string; total_count: string }>(
      `
      WITH memberships AS (
        SELECT
          m.stream_id,
          m.member_id,
          COALESCE(se.sequence, 0) as last_read_seq
        FROM (
          SELECT unnest($1::text[]) as stream_id, unnest($2::text[]) as member_id, unnest($3::text[]) as last_read_event_id
        ) m
        LEFT JOIN stream_events se ON se.id = m.last_read_event_id AND se.workspace_id = $4
      )
      SELECT
        m.stream_id,
        GREATEST(
          c.above_watermark
          - (
              SELECT COUNT(*) FROM stream_member_message_reads r
              WHERE r.workspace_id = $4 AND r.stream_id = m.stream_id AND r.member_id = m.member_id
            ),
          0
        )::text as unread_count,
        COALESCE(q.message_ordinal, 0)::text as total_count
      FROM memberships m
      LEFT JOIN stream_sequences q ON q.workspace_id = $4 AND q.stream_id = m.stream_id
      CROSS JOIN LATERAL (
        SELECT COUNT(*) AS above_watermark
        FROM stream_events e
        WHERE e.workspace_id = $4 AND e.stream_id = m.stream_id AND e.event_type = 'message_created'
          AND e.sequence > m.last_read_seq
      ) c
    `,
      [streamIds, memberIds, lastReadEventIds, workspaceId]
    )

    const map = new Map<string, { unreadCount: number; totalCount: number }>()
    for (const row of result.rows) {
      map.set(row.stream_id, {
        unreadCount: parseInt(row.unread_count, 10),
        totalCount: parseInt(row.total_count, 10),
      })
    }
    return map
  },

  /**
   * Batch {@link countMessagesThrough}: each stream's message ordinal at its
   * given sequence, derived the same way. Streams absent from the result have
   * no messages at or below it.
   */
  async countMessagesThroughBatch(
    db: Querier,
    workspaceId: string,
    sequences: Map<string, string>
  ): Promise<Map<string, number>> {
    if (sequences.size === 0) return new Map()
    const result = await db.query<{ stream_id: string; count: string }>(sql`
      WITH input AS (
        SELECT unnest(${[...sequences.keys()]}::text[]) AS stream_id,
               unnest(${[...sequences.values()]}::bigint[]) AS sequence
      )
      SELECT i.stream_id, (q.message_ordinal - above.count)::text AS count
      FROM input i
      JOIN stream_sequences q ON q.workspace_id = ${workspaceId} AND q.stream_id = i.stream_id
      CROSS JOIN LATERAL (
        SELECT COUNT(*) AS count
        FROM stream_events e
        WHERE e.workspace_id = ${workspaceId}
          AND e.stream_id = i.stream_id
          AND e.event_type = 'message_created'
          AND e.sequence > i.sequence
      ) above
      WHERE q.message_ordinal - above.count > 0
    `)
    return new Map(result.rows.map((row) => [row.stream_id, parseInt(row.count, 10)]))
  },

  /**
   * Count message_created events at or below a sequence — the message's
   * ordinal position in its stream — as the stream's stored message ordinal
   * minus the messages above the sequence, so the cost scales with what
   * follows the position rather than the stream's history. One statement
   * reads both, so they come from one snapshot and agree under concurrent
   * writers. A stream without a sequence row has no events.
   */
  async countMessagesThrough(db: Querier, workspaceId: string, streamId: string, sequence: bigint): Promise<number> {
    const result = await db.query<{ count: string }>(sql`
      SELECT (
        COALESCE(
          (SELECT message_ordinal FROM stream_sequences WHERE workspace_id = ${workspaceId} AND stream_id = ${streamId}),
          0
        )
        - (
          SELECT COUNT(*)
          FROM stream_events
          WHERE workspace_id = ${workspaceId}
            AND stream_id = ${streamId}
            AND event_type = 'message_created'
            AND sequence > ${sequence.toString()}
        )
      )::text AS count
    `)
    return parseInt(result.rows[0].count, 10)
  },

  /**
   * An event's sequence plus the stream's message ordinal at that position
   * (count of message_created events with sequence ≤ the event's), derived
   * like {@link countMessagesThrough}. Returns null when the event doesn't
   * exist in the stream — callers mirror the unread query's
   * COALESCE(sequence, 0) convention for missing events.
   */
  async getMessageOrdinalForEvent(
    db: Querier,
    workspaceId: string,
    streamId: string,
    eventId: string
  ): Promise<{ sequence: bigint; messageOrdinal: number } | null> {
    const result = await db.query<{ sequence: string; message_ordinal: string }>(sql`
      SELECT
        se.sequence,
        (
          q.message_ordinal
          - (
            SELECT COUNT(*)
            FROM stream_events e
            WHERE e.workspace_id = se.workspace_id
              AND e.stream_id = se.stream_id
              AND e.event_type = 'message_created'
              AND e.sequence > se.sequence
          )
        )::text AS message_ordinal
      FROM stream_events se
      JOIN stream_sequences q ON q.workspace_id = se.workspace_id AND q.stream_id = se.stream_id
      WHERE se.workspace_id = ${workspaceId}
        AND se.id = ${eventId}
        AND se.stream_id = ${streamId}
    `)
    const row = result.rows[0]
    if (!row) return null
    return { sequence: BigInt(row.sequence), messageOrdinal: parseInt(row.message_ordinal, 10) }
  },

  /**
   * Resolve a batch of event ids to their per-stream `sequence` (bigint as
   * string). Missing ids are absent from the map. Backs the bootstrap membership
   * `lastReadSequence` — the client needs the watermark's sequence to place its
   * read frontier against the sparse overlay.
   */
  async getSequencesByEventIds(db: Querier, workspaceId: string, eventIds: string[]): Promise<Map<string, string>> {
    if (eventIds.length === 0) return new Map()
    const result = await db.query<{ id: string; sequence: string }>(sql`
      SELECT id, sequence FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND id = ANY(${eventIds}::text[])
    `)
    const map = new Map<string, string>()
    for (const row of result.rows) map.set(row.id, row.sequence)
    return map
  },

  /**
   * Get the latest event ID for multiple streams.
   * Returns a map of streamId -> latestEventId
   */
  async getLatestEventIdByStreamBatch(
    db: Querier,
    workspaceId: string,
    streamIds: string[]
  ): Promise<Map<string, string>> {
    if (streamIds.length === 0) return new Map()

    const result = await db.query<{ stream_id: string; latest_event_id: string }>(sql`
      SELECT DISTINCT ON (stream_id) stream_id, id as latest_event_id
      FROM stream_events
      WHERE workspace_id = ${workspaceId}
        AND stream_id = ANY(${streamIds})
      ORDER BY stream_id, sequence DESC
    `)

    const map = new Map<string, string>()
    for (const row of result.rows) {
      map.set(row.stream_id, row.latest_event_id)
    }
    return map
  },
}
