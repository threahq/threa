import type {
  AgentSessionStatus,
  AgentStepType,
  AgentToolEffect,
  EnclaveSealedMessage,
  ToolVerificationStatus,
  TraceSource,
} from "@threahq/types"
import { AgentSessionStatuses, AgentStepTypes, BotInvocationStatuses, StreamTypes, toIngestText } from "@threahq/types"
import { modelMessageSchema } from "ai"
import type { ReplayChainSession, ReplayCompaction, ReplayTranscript } from "@threahq/agent-runtime"
import { z } from "zod"
import type { Querier } from "../../db"
import { sql } from "../../db"

interface SessionRow {
  id: string
  workspace_id: string
  stream_id: string
  persona_id: string
  trigger_message_id: string | null
  trigger_message_revision: number | null
  supersedes_session_id: string | null
  status: string
  current_step: number
  current_step_type: string | null
  server_id: string | null
  callback_token_hash: string | null
  reply_key_generation: number | null
  heartbeat_at: Date | null
  abort_requested_at: Date | null
  response_message_id: string | null
  error: string | null
  last_seen_sequence: string | null
  sent_message_ids: string[] | null
  context_message_ids: string[] | null
  episode_summary: string | null
  response_validation_failed: boolean
  provider_failed_model: string | null
  reflective_captured_at: Date | null
  created_at: Date
  completed_at: Date | null
}

interface StepRow {
  id: string
  session_id: string
  step_number: number
  step_type: string
  content: unknown
  content_ciphertext: string | null
  content_envelope: unknown | null
  sources: TraceSource[] | null
  message_id: string | null
  tokens_used: number | null
  verification_status: string | null
  verification_reason: string | null
  effects: AgentToolEffect[] | null
  started_at: Date
  completed_at: Date | null
}

interface SessionProgressSnapshotRow {
  id: string
  current_step_type: string | null
  step_count: string
  message_count: number
}

export interface AgentSession {
  id: string
  workspaceId: string
  streamId: string
  personaId: string
  triggerMessageId: string | null
  triggerMessageRevision: number | null
  supersedesSessionId: string | null
  status: AgentSessionStatus
  currentStep: number
  currentStepType: AgentStepType | null
  serverId: string | null
  callbackTokenHash: string | null
  replyKeyGeneration: number | null
  heartbeatAt: Date | null
  abortRequestedAt: Date | null
  responseMessageId: string | null
  error: string | null
  lastSeenSequence: bigint | null
  sentMessageIds: string[]
  contextMessageIds: string[]
  episodeSummary: string | null
  responseValidationFailed: boolean
  providerFailedRoute: string | null
  reflectiveCapturedAt: Date | null
  createdAt: Date
  completedAt: Date | null
}

export interface AgentSessionStep {
  id: string
  sessionId: string
  stepNumber: number
  stepType: AgentStepType
  content: unknown
  contentCiphertext: string | null
  contentEnvelope: unknown | null
  sources: TraceSource[] | null
  messageId: string | null
  tokensUsed: number | null
  verification?: { status: ToolVerificationStatus; reason?: string }
  effects?: AgentToolEffect[]
  startedAt: Date
  completedAt: Date | null
}

export interface AgentSessionCursor {
  createdAt: Date
  id: string
}

export interface AgentSessionProgressSnapshot {
  sessionId: string
  currentStepType: AgentStepType | null
  stepCount: number
  messageCount: number
}

export interface RecentDigestStep {
  step: AgentSessionStep
  sessionCreatedAt: Date
  sessionCompletedAt: Date | null
}

export interface SealedTranscriptForReplay {
  sessionId: string
  triggerSequence: bigint | null
  sealed: EnclaveSealedMessage
}

export interface SessionTranscript extends ReplayTranscript {
  afterSequence: bigint | null
}

export interface SessionCompaction extends ReplayCompaction {
  throughSessionId: string
  throughCompletedAt: string
}

interface ChainSession extends ReplayChainSession {
  completedAt: string
}

export interface ReplayableSession extends ChainSession {
  transcript: SessionTranscript | null
}

export interface StoredConversation {
  compaction: SessionCompaction | null
  compactedSessions: ChainSession[]
  sessions: ReplayableSession[]
}

const storedTranscriptSchema = z.object({
  messages: z.array(modelMessageSchema),
  afterSequence: z
    .string()
    .regex(/^\d+$/)
    .nullable()
    .transform((value) => (value === null ? null : BigInt(value))),
  sourceStreamIds: z.array(z.string()),
  audienceBrowses: z.boolean(),
})

const storedCompactionSchema = z.object({
  summary: z.string(),
  throughSessionId: z.string(),
  throughCompletedAt: z.string(),
  sourceStreamIds: z.array(z.string()),
  audienceBrowses: z.boolean(),
})

function serializeForIngest(value: unknown): string {
  return JSON.stringify(value, (_key, field) => (typeof field === "string" ? toIngestText(field) : field))
}

function serializeTranscript(transcript: SessionTranscript): string {
  return serializeForIngest({ ...transcript, afterSequence: transcript.afterSequence?.toString() ?? null })
}

export interface InsertSessionParams {
  id: string
  workspaceId: string
  streamId: string
  personaId: string
  triggerMessageId: string
  triggerMessageRevision?: number | null
  supersedesSessionId?: string | null
  status?: AgentSessionStatus
  serverId?: string
}

export interface UpsertStepParams {
  id: string
  sessionId: string
  stepNumber: number
  stepType: AgentStepType
  content?: unknown
  sources?: TraceSource[]
  messageId?: string
  tokensUsed?: number
  startedAt: Date
  completedAt?: Date
}

export interface AppendStepParams {
  id: string
  sessionId: string
  stepType: AgentStepType
  content?: unknown
  contentCiphertext?: string
  contentEnvelope?: unknown
  sources?: TraceSource[]
  messageId?: string
  tokensUsed?: number
  startedAt: Date
  completedAt?: Date
  clientStepId?: string
}

function mapRowToSession(row: SessionRow): AgentSession {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    streamId: row.stream_id,
    personaId: row.persona_id,
    triggerMessageId: row.trigger_message_id,
    triggerMessageRevision: row.trigger_message_revision,
    supersedesSessionId: row.supersedes_session_id,
    status: row.status as AgentSessionStatus,
    currentStep: row.current_step,
    currentStepType: row.current_step_type as AgentStepType | null,
    serverId: row.server_id,
    callbackTokenHash: row.callback_token_hash,
    replyKeyGeneration: row.reply_key_generation,
    heartbeatAt: row.heartbeat_at,
    abortRequestedAt: row.abort_requested_at,
    responseMessageId: row.response_message_id,
    error: row.error,
    lastSeenSequence: row.last_seen_sequence ? BigInt(row.last_seen_sequence) : null,
    sentMessageIds: row.sent_message_ids ?? [],
    contextMessageIds: row.context_message_ids ?? [],
    episodeSummary: row.episode_summary,
    responseValidationFailed: row.response_validation_failed,
    providerFailedRoute: row.provider_failed_model,
    reflectiveCapturedAt: row.reflective_captured_at,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }
}

function mapRowToStep(row: StepRow): AgentSessionStep {
  return {
    id: row.id,
    sessionId: row.session_id,
    stepNumber: row.step_number,
    stepType: row.step_type as AgentStepType,
    content: row.content,
    contentCiphertext: row.content_ciphertext,
    contentEnvelope: row.content_envelope,
    sources: row.sources,
    messageId: row.message_id,
    tokensUsed: row.tokens_used,
    verification: row.verification_status
      ? {
          status: row.verification_status as ToolVerificationStatus,
          ...(row.verification_reason ? { reason: row.verification_reason } : {}),
        }
      : undefined,
    effects: row.effects ?? undefined,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  }
}

const SESSION_SELECT_FIELDS = `
  id, workspace_id, stream_id, persona_id, trigger_message_id, trigger_message_revision, supersedes_session_id,
  status, current_step, current_step_type, server_id, callback_token_hash, reply_key_generation, heartbeat_at,
  abort_requested_at, response_message_id, error, last_seen_sequence,
  sent_message_ids, context_message_ids, episode_summary, response_validation_failed,
  provider_failed_model, reflective_captured_at, created_at, completed_at
`

const APPEND_STEP_ATTEMPTS = 20

const STEP_SELECT_FIELDS = `
  id, session_id, step_number, step_type,
  content, content_ciphertext, content_envelope,
  sources, message_id, tokens_used, verification_status, verification_reason, effects,
  started_at, completed_at
`

const CLOSE_OPEN_STEPS_CTE = `
  -- threa:cross-workspace cte:updated -- spliced into statements whose updated CTE pins workspace_id
  closed_steps AS (
  UPDATE agent_session_steps step
  SET completed_at = updated.completed_at
  FROM updated
  WHERE step.session_id = updated.id
    AND step.workspace_id = updated.workspace_id
    AND step.completed_at IS NULL
    AND updated.completed_at IS NOT NULL
)`

export const AgentSessionRepository = {
  async insert(db: Querier, params: InsertSessionParams): Promise<AgentSession> {
    const status = params.status ?? AgentSessionStatuses.PENDING
    const result = await db.query<SessionRow>(
      sql`
        INSERT INTO agent_sessions (
          id, workspace_id, stream_id, persona_id, trigger_message_id,
          trigger_message_revision, supersedes_session_id,
          status, server_id, heartbeat_at
        ) VALUES (
          ${params.id},
          ${params.workspaceId},
          ${params.streamId},
          ${params.personaId},
          ${params.triggerMessageId},
          ${params.triggerMessageRevision ?? null},
          ${params.supersedesSessionId ?? null},
          ${status},
          ${params.serverId ?? null},
          ${params.serverId ? new Date() : null}
        )
        RETURNING ${sql.raw(SESSION_SELECT_FIELDS)}
      `
    )
    return mapRowToSession(result.rows[0])
  },

  async insertRunningOrSkip(
    db: Querier,
    params: Omit<InsertSessionParams, "status" | "triggerMessageId"> & {
      triggerMessageId: string | null
      initialSequence: bigint
      callbackTokenHash?: string
      replyKeyGeneration?: number
    }
  ): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        INSERT INTO agent_sessions (
          id, workspace_id, stream_id, persona_id, trigger_message_id,
          trigger_message_revision, supersedes_session_id,
          status, server_id, callback_token_hash, reply_key_generation, heartbeat_at, last_seen_sequence
        ) VALUES (
          ${params.id},
          ${params.workspaceId},
          ${params.streamId},
          ${params.personaId},
          ${params.triggerMessageId},
          ${params.triggerMessageRevision ?? null},
          ${params.supersedesSessionId ?? null},
          ${AgentSessionStatuses.RUNNING},
          ${params.serverId ?? null},
          ${params.callbackTokenHash ?? null},
          ${params.replyKeyGeneration ?? null},
          ${params.serverId ? new Date() : null},
          ${params.initialSequence.toString()}
        )
        ON CONFLICT DO NOTHING
        RETURNING ${sql.raw(SESSION_SELECT_FIELDS)}
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async findById(db: Querier, workspaceId: string, id: string): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND id = ${id}
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async findByIdForCallback(db: Querier, id: string): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        -- threa:cross-workspace agent_sessions -- enclave callbacks carry only the session id; session ids are minted per workspace and never copied
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE id = ${id}
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async findByIdForUpdate(db: Querier, workspaceId: string, id: string): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND id = ${id}
        FOR UPDATE
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async findByTriggerMessage(
    db: Querier,
    workspaceId: string,
    triggerMessageId: string,
    cursor?: AgentSessionCursor,
    personaId?: string
  ): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND trigger_message_id = ${triggerMessageId}
          AND (${personaId ?? null}::text IS NULL OR persona_id = ${personaId ?? null})
          AND (${cursor?.createdAt ?? null}::timestamptz IS NULL OR (created_at, id) < (${cursor?.createdAt ?? null}, ${cursor?.id ?? null}))
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async listByTriggerMessage(db: Querier, workspaceId: string, triggerMessageId: string): Promise<AgentSession[]> {
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND trigger_message_id = ${triggerMessageId}
        ORDER BY created_at DESC
      `
    )
    return result.rows.map(mapRowToSession)
  },

  async findProgressSnapshotsByIds(
    db: Querier,
    workspaceId: string,
    sessionIds: string[]
  ): Promise<Map<string, AgentSessionProgressSnapshot>> {
    if (sessionIds.length === 0) return new Map()
    const result = await db.query<SessionProgressSnapshotRow>(
      sql`
        SELECT
          s.id,
          s.current_step_type,
          COUNT(st.id) AS step_count,
          COALESCE(array_length(s.sent_message_ids, 1), 0) AS message_count
        FROM agent_sessions s
        LEFT JOIN agent_session_steps st ON st.session_id = s.id AND st.workspace_id = s.workspace_id
        WHERE s.workspace_id = ${workspaceId}
          AND s.id = ANY(${sessionIds})
          AND s.status = ${AgentSessionStatuses.RUNNING}
        GROUP BY s.id, s.current_step_type, s.sent_message_ids
      `
    )
    return new Map(
      result.rows.map((row) => [
        row.id,
        {
          sessionId: row.id,
          currentStepType: row.current_step_type as AgentStepType | null,
          stepCount: Number(row.step_count),
          messageCount: row.message_count,
        },
      ])
    )
  },

  async updateStatus(
    db: Querier,
    workspaceId: string,
    id: string,
    status: AgentSessionStatus,
    extras?: {
      serverId?: string
      responseMessageId?: string
      sentMessageIds?: string[]
      error?: string
      providerFailedRoute?: string | null
      onlyIfStatus?: AgentSessionStatus
      onlyIfStatusIn?: AgentSessionStatus[]
    }
  ): Promise<AgentSession | null> {
    const now = new Date()
    let completedAt: Date | null = null
    if (
      status === AgentSessionStatuses.COMPLETED ||
      status === AgentSessionStatuses.FAILED ||
      status === AgentSessionStatuses.DELETED ||
      status === AgentSessionStatuses.SUPERSEDED
    ) {
      completedAt = now
    }

    const shouldClearCurrentStepType =
      status === AgentSessionStatuses.DELETED || status === AgentSessionStatuses.SUPERSEDED
    const heartbeatAt = status === AgentSessionStatuses.RUNNING ? now : null

    const values: unknown[] = [
      status,
      extras?.serverId ?? null,
      heartbeatAt,
      extras?.responseMessageId ?? null,
      extras?.sentMessageIds ?? null,
      extras?.error ?? null,
      shouldClearCurrentStepType,
      completedAt,
      workspaceId,
      id,
      extras?.providerFailedRoute !== undefined,
      extras?.providerFailedRoute ?? null,
    ]

    let statusClause = ""
    if (extras?.onlyIfStatusIn && extras.onlyIfStatusIn.length > 0) {
      values.push(extras.onlyIfStatusIn)
      statusClause = ` AND status = ANY($${values.length})`
    } else if (extras?.onlyIfStatus) {
      values.push(extras.onlyIfStatus)
      statusClause = ` AND status = $${values.length}`
    }

    const query = `
      WITH updated AS (
      UPDATE agent_sessions
      SET
        status = $1,
        server_id = COALESCE($2, server_id),
        heartbeat_at = COALESCE($3, heartbeat_at),
        response_message_id = COALESCE($4, response_message_id),
        sent_message_ids = COALESCE($5, sent_message_ids),
        error = COALESCE($6, error),
        current_step_type = CASE WHEN $7 THEN NULL ELSE current_step_type END,
        completed_at = $8,
        provider_failed_model = CASE WHEN $11::boolean THEN $12::text ELSE provider_failed_model END
      WHERE workspace_id = $9 AND id = $10${statusClause}
      RETURNING ${SESSION_SELECT_FIELDS}
      ), ${CLOSE_OPEN_STEPS_CTE}
      SELECT * FROM updated
    `

    const result = await db.query<SessionRow>({ text: query, values })
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async requestAbort(db: Querier, workspaceId: string, id: string): Promise<boolean> {
    const result = await db.query(
      sql`
        UPDATE agent_sessions
        SET abort_requested_at = COALESCE(abort_requested_at, NOW())
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND status = ${AgentSessionStatuses.RUNNING}
      `
    )
    return (result.rowCount ?? 0) > 0
  },

  async updateHeartbeat(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(
      sql`
        UPDATE agent_sessions
        SET heartbeat_at = NOW()
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `
    )
  },

  async updateInvocationReplyKeyGeneration(
    db: Querier,
    params: { workspaceId: string; invocationId: string; replyKeyGeneration: number }
  ): Promise<boolean> {
    const result = await db.query(sql`
      UPDATE agent_sessions session
      SET reply_key_generation = ${params.replyKeyGeneration}
      FROM bot_invocations invocation
      WHERE session.workspace_id = ${params.workspaceId}
        AND session.id = ${params.invocationId}
        AND session.status = ${AgentSessionStatuses.RUNNING}
        AND invocation.id = session.id
        AND invocation.workspace_id = ${params.workspaceId}
        AND invocation.status = 'claimed'
    `)
    return (result.rowCount ?? 0) > 0
  },

  async updateCurrentStepType(
    db: Querier,
    workspaceId: string,
    id: string,
    stepType: AgentStepType | null
  ): Promise<void> {
    await db.query(
      sql`
        UPDATE agent_sessions
        SET current_step_type = ${stepType}, heartbeat_at = NOW()
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `
    )
  },

  async findOrphaned(db: Querier, staleThresholdSeconds: number = 60): Promise<AgentSession[]> {
    const result = await db.query<SessionRow>(
      sql`
        -- threa:cross-workspace agent_sessions -- the orphan sweeper scans every workspace
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE status = ${AgentSessionStatuses.RUNNING}
          AND heartbeat_at < NOW() - INTERVAL '1 second' * ${staleThresholdSeconds}
          AND NOT EXISTS (
            SELECT 1 FROM bot_invocations
            WHERE bot_invocations.id = agent_sessions.id
              AND bot_invocations.workspace_id = agent_sessions.workspace_id
              AND bot_invocations.status = ${BotInvocationStatuses.CLAIMED}
              AND bot_invocations.claim_expires_at > NOW()
          )
      `
    )
    return result.rows.map(mapRowToSession)
  },

  async findRunningByStream(
    db: Querier,
    workspaceId: string,
    streamId: string,
    personaId: string
  ): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND persona_id = ${personaId}
          AND status = ${AgentSessionStatuses.RUNNING}
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async findRunningByStreams(db: Querier, workspaceId: string, streamIds: readonly string[]): Promise<AgentSession[]> {
    if (streamIds.length === 0) return []
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ANY(${streamIds as string[]})
          AND status = ${AgentSessionStatuses.RUNNING}
      `
    )
    return result.rows.map(mapRowToSession)
  },

  async countStepsBySessions(
    db: Querier,
    workspaceId: string,
    sessionIds: readonly string[]
  ): Promise<Map<string, { stepCount: number; messageCount: number }>> {
    if (sessionIds.length === 0) return new Map()
    const result = await db.query<{ session_id: string; step_count: string; message_count: string }>(
      sql`
        SELECT
          session_id,
          COUNT(*) AS step_count,
          COUNT(*) FILTER (
            WHERE step_type IN (${AgentStepTypes.MESSAGE_SENT}, ${AgentStepTypes.MESSAGE_EDITED})
          ) AS message_count
        FROM agent_session_steps
        WHERE workspace_id = ${workspaceId}
          AND session_id = ANY(${sessionIds as string[]})
        GROUP BY session_id
      `
    )
    return new Map(
      result.rows.map((row) => [
        row.session_id,
        { stepCount: Number(row.step_count), messageCount: Number(row.message_count) },
      ])
    )
  },

  async listRunningByWorkspace(
    db: Querier,
    workspaceId: string
  ): Promise<
    Array<{
      sessionId: string
      streamId: string
      rootStreamId: string
      parentAnchorId: string | null
      triggerMessageId: string | null
      personaId: string
      startedAt: Date
      currentStepType: AgentStepType | null
    }>
  > {
    const result = await db.query<{
      session_id: string
      stream_id: string
      root_stream_id: string
      parent_anchor_id: string | null
      trigger_message_id: string | null
      persona_id: string
      started_at: Date
      current_step_type: string | null
    }>(
      sql`
        SELECT
          se.id AS session_id,
          se.stream_id,
          CASE WHEN st.root_stream_id IS NULL THEN se.stream_id ELSE st.root_stream_id END AS root_stream_id,
          CASE WHEN st.type = ${StreamTypes.THREAD} THEN st.parent_anchor_id END AS parent_anchor_id,
          se.trigger_message_id,
          se.persona_id,
          se.created_at AS started_at,
          se.current_step_type
        FROM agent_sessions se
        JOIN streams st ON st.id = se.stream_id AND st.workspace_id = se.workspace_id
        WHERE se.workspace_id = ${workspaceId}
          AND se.status = ${AgentSessionStatuses.RUNNING}
      `
    )
    return result.rows.map((row) => ({
      sessionId: row.session_id,
      streamId: row.stream_id,
      rootStreamId: row.root_stream_id,
      parentAnchorId: row.parent_anchor_id,
      triggerMessageId: row.trigger_message_id,
      personaId: row.persona_id,
      startedAt: row.started_at,
      currentStepType: row.current_step_type as AgentStepType | null,
    }))
  },

  async findLatestByStream(
    db: Querier,
    workspaceId: string,
    streamId: string,
    cursor?: AgentSessionCursor
  ): Promise<AgentSession | null> {
    const result = await db.query<SessionRow>(
      sql`
        SELECT ${sql.raw(SESSION_SELECT_FIELDS)}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND stream_id = ${streamId}
          AND (${cursor?.createdAt ?? null}::timestamptz IS NULL OR (created_at, id) < (${cursor?.createdAt ?? null}, ${cursor?.id ?? null}))
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async updateContextMessageIds(db: Querier, workspaceId: string, id: string, messageIds: string[]): Promise<void> {
    await db.query(
      sql`
        UPDATE agent_sessions
        SET context_message_ids = ${messageIds}
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `
    )
  },

  async setReflectiveCaptured(db: Querier, workspaceId: string, id: string, at: Date): Promise<boolean> {
    const result = await db.query(
      sql`
        UPDATE agent_sessions
        SET reflective_captured_at = ${at}
        WHERE workspace_id = ${workspaceId} AND id = ${id} AND reflective_captured_at IS NULL
      `
    )
    return (result.rowCount ?? 0) > 0
  },

  async clearReflectiveCaptured(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(
      sql`
        UPDATE agent_sessions
        SET reflective_captured_at = NULL
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `
    )
  },

  async markResponseValidationFailed(db: Querier, workspaceId: string, id: string): Promise<void> {
    await db.query(
      sql`
        UPDATE agent_sessions
        SET response_validation_failed = TRUE
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `
    )
  },

  async updateLastSeenSequence(db: Querier, workspaceId: string, id: string, sequence: bigint): Promise<void> {
    await db.query(
      sql`
        UPDATE agent_sessions
        SET last_seen_sequence = ${sequence.toString()}, heartbeat_at = NOW()
        WHERE workspace_id = ${workspaceId} AND id = ${id}
      `
    )
  },

  async completeSession(
    db: Querier,
    workspaceId: string,
    id: string,
    params: {
      lastSeenSequence: bigint
      responseMessageId?: string | null
      sentMessageIds?: string[]
      transcript?: SessionTranscript | null
      sealedTranscript?: EnclaveSealedMessage | null
      recoverFromFailed?: boolean
    }
  ): Promise<AgentSession | null> {
    const allowedStatuses = params.recoverFromFailed
      ? [AgentSessionStatuses.RUNNING, AgentSessionStatuses.FAILED]
      : [AgentSessionStatuses.RUNNING]
    const result = await db.query<SessionRow>(
      sql`
        WITH updated AS (
        UPDATE agent_sessions
        SET
          status = ${AgentSessionStatuses.COMPLETED},
          last_seen_sequence = ${params.lastSeenSequence.toString()},
          response_message_id = ${params.responseMessageId ?? null},
          sent_message_ids = ${params.sentMessageIds ?? null},
          transcript = ${params.transcript ? serializeTranscript(params.transcript) : null},
          sealed_transcript_ciphertext = ${params.sealedTranscript ? Buffer.from(params.sealedTranscript.ciphertext, "base64") : null},
          sealed_transcript_envelope = ${params.sealedTranscript ? JSON.stringify(params.sealedTranscript.envelope) : null},
          current_step_type = NULL,
          error = NULL,
          completed_at = NOW()
        WHERE workspace_id = ${workspaceId}
          AND id = ${id}
          AND status = ANY(${allowedStatuses})
        RETURNING ${sql.raw(SESSION_SELECT_FIELDS)}
        ), ${sql.raw(CLOSE_OPEN_STEPS_CTE)}
        SELECT * FROM updated
      `
    )
    return result.rows[0] ? mapRowToSession(result.rows[0]) : null
  },

  async appendStep(db: Querier, workspaceId: string, params: AppendStepParams): Promise<AgentSessionStep> {
    const session = await db.query(
      sql`SELECT 1 FROM agent_sessions WHERE workspace_id = ${workspaceId} AND id = ${params.sessionId}`
    )
    if (session.rowCount === 0) {
      throw new Error(`agent_sessions row not found for session id ${params.sessionId}`)
    }

    for (let attempt = 0; attempt < APPEND_STEP_ATTEMPTS; attempt++) {
      const result = await db.query<StepRow>(
        sql`
            INSERT INTO agent_session_steps (
              id, workspace_id, session_id, step_number, step_type, content,
              content_ciphertext, content_envelope, sources,
              message_id, tokens_used, started_at, completed_at, client_step_id
            )
            SELECT
              ${params.id},
              ${workspaceId},
              ${params.sessionId},
              COALESCE(MAX(step_number), 0) + 1,
              ${params.stepType},
              ${params.content != null ? JSON.stringify(params.content) : null},
              ${params.contentCiphertext ?? null},
              ${params.contentEnvelope ? JSON.stringify(params.contentEnvelope) : null},
              ${params.sources ? JSON.stringify(params.sources) : null},
              ${params.messageId ?? null},
              ${params.tokensUsed ?? null},
              ${params.startedAt},
              ${params.completedAt ?? null},
              ${params.clientStepId ?? null}
            FROM agent_session_steps
            WHERE workspace_id = ${workspaceId}
              AND session_id = ${params.sessionId}
            ON CONFLICT DO NOTHING
            RETURNING ${sql.raw(STEP_SELECT_FIELDS)}
          `
      )
      if (result.rows[0]) return mapRowToStep(result.rows[0])
      if (params.clientStepId) {
        const existing = await db.query<StepRow>(
          sql`
              SELECT ${sql.raw(STEP_SELECT_FIELDS)} FROM agent_session_steps
              WHERE workspace_id = ${workspaceId}
                AND session_id = ${params.sessionId}
                AND client_step_id = ${params.clientStepId}
            `
        )
        if (existing.rows[0]) return mapRowToStep(existing.rows[0])
      }
      const sameId = await db.query(
        sql`
          -- threa:cross-workspace agent_session_steps -- the primary key is global, so a step id taken in this scope fails fast; one taken in a workspace row-level security hides ends at the attempt cap
          SELECT 1 FROM agent_session_steps WHERE id = ${params.id}`
      )
      if ((sameId.rowCount ?? 0) > 0) {
        throw new Error(`agent_session_steps row already exists for step id ${params.id}`)
      }
    }
    throw new Error(`agent_session_steps could not append step id ${params.id}`)
  },

  async upsertStep(db: Querier, workspaceId: string, params: UpsertStepParams): Promise<AgentSessionStep> {
    const result = await db.query<StepRow>(
      sql`
        INSERT INTO agent_session_steps (
          id, workspace_id, session_id, step_number, step_type, content, sources,
          message_id, tokens_used, started_at, completed_at
        )
        SELECT
          ${params.id},
          ${workspaceId},
          ${params.sessionId},
          ${params.stepNumber},
          ${params.stepType},
          ${params.content ? JSON.stringify(params.content) : null},
          ${params.sources ? JSON.stringify(params.sources) : null},
          ${params.messageId ?? null},
          ${params.tokensUsed ?? null},
          ${params.startedAt},
          ${params.completedAt ?? null}
        FROM agent_sessions
        WHERE workspace_id = ${workspaceId}
          AND id = ${params.sessionId}
        ON CONFLICT (session_id, step_number) DO UPDATE
        SET
          step_type = EXCLUDED.step_type,
          content = COALESCE(EXCLUDED.content, agent_session_steps.content),
          sources = COALESCE(EXCLUDED.sources, agent_session_steps.sources),
          message_id = COALESCE(EXCLUDED.message_id, agent_session_steps.message_id),
          tokens_used = COALESCE(EXCLUDED.tokens_used, agent_session_steps.tokens_used),
          -- On retry, reset both timestamps: new attempt = new start, clear old completion
          started_at = EXCLUDED.started_at,
          completed_at = EXCLUDED.completed_at,
          -- ...and the guardian verdict, for the same reason. A resumed session
          -- restarts step numbering, so step N of attempt 2 is a DIFFERENT call
          -- from step N of attempt 1 — often a tier-1 one. COALESCE-ing here
          -- would show the earlier attempt's approval badge on it.
          verification_status = NULL,
          verification_reason = NULL,
          -- Same reason: attempt 2's step N is a different call, and inheriting
          -- attempt 1's effects would claim writes this attempt never made.
          effects = NULL
        RETURNING ${sql.raw(STEP_SELECT_FIELDS)}
      `
    )
    if (!result.rows[0]) {
      throw new Error(`agent_sessions row not found for session id ${params.sessionId}`)
    }
    return mapRowToStep(result.rows[0])
  },

  async finalizeStepByClientStepId(
    db: Querier,
    workspaceId: string,
    params: {
      sessionId: string
      clientStepId: string
      stepType: AgentStepType
      content: unknown
      completedAt: Date
      durationMs?: number
    }
  ): Promise<AgentSessionStep | null> {
    const startedAt =
      params.durationMs !== undefined ? new Date(params.completedAt.getTime() - params.durationMs) : null
    const result = await db.query<StepRow>(
      sql`
        UPDATE agent_session_steps
        SET
          step_type = ${params.stepType},
          content = ${JSON.stringify(params.content)},
          completed_at = ${params.completedAt},
          started_at = COALESCE(${startedAt}::timestamptz, started_at)
        WHERE workspace_id = ${workspaceId}
          AND session_id = ${params.sessionId}
          AND client_step_id = ${params.clientStepId}
          AND completed_at IS NULL
        RETURNING ${sql.raw(STEP_SELECT_FIELDS)}
      `
    )
    return result.rows[0] ? mapRowToStep(result.rows[0]) : null
  },

  async updateStep(
    db: Querier,
    workspaceId: string,
    stepId: string,
    params: {
      content?: unknown
      contentCiphertext?: string
      contentEnvelope?: unknown
      sources?: TraceSource[]
      messageId?: string
      verification?: { status: ToolVerificationStatus; reason?: string }
      effects?: AgentToolEffect[]
      completedAt?: Date
      sessionId?: string
      requireRunning?: boolean
    }
  ): Promise<AgentSessionStep | null> {
    const result = await db.query<StepRow>(
      sql`
        UPDATE agent_session_steps
        SET
          content = COALESCE(${params.content != null ? JSON.stringify(params.content) : null}, content),
          content_ciphertext = COALESCE(${params.contentCiphertext ?? null}, content_ciphertext),
          content_envelope = COALESCE(${params.contentEnvelope ? JSON.stringify(params.contentEnvelope) : null}, content_envelope),
          sources = COALESCE(${params.sources ? JSON.stringify(params.sources) : null}, sources),
          message_id = COALESCE(${params.messageId ?? null}, message_id),
          verification_status = COALESCE(${params.verification?.status ?? null}, verification_status),
          verification_reason = COALESCE(${params.verification?.reason ?? null}, verification_reason),
          effects = COALESCE(${params.effects ? JSON.stringify(params.effects) : null}, effects),
          completed_at = COALESCE(${params.completedAt ?? null}, completed_at)
        WHERE workspace_id = ${workspaceId}
          AND id = ${stepId}
          AND (${params.sessionId ?? null}::text IS NULL OR session_id = ${params.sessionId ?? null})
          ${sql.raw(params.requireRunning ? "AND completed_at IS NULL" : "")}
        RETURNING ${sql.raw(STEP_SELECT_FIELDS)}
      `
    )
    return result.rows[0] ? mapRowToStep(result.rows[0]) : null
  },

  async findStepsBySession(
    db: Querier,
    workspaceId: string,
    sessionId: string,
    limit: number = 500
  ): Promise<AgentSessionStep[]> {
    const result = await db.query<StepRow>(
      sql`
        SELECT ${sql.raw(STEP_SELECT_FIELDS)}
        FROM agent_session_steps
        WHERE workspace_id = ${workspaceId}
          AND session_id = ${sessionId}
        ORDER BY step_number ASC
        LIMIT ${limit}
      `
    )
    return result.rows.map(mapRowToStep)
  },

  async loadConversation(
    db: Querier,
    workspaceId: string,
    params: { streamId: string; personaId: string }
  ): Promise<StoredConversation> {
    const result = await db.query<{
      id: string
      completed_at: string
      last_seen_sequence: string | null
      sent_message_ids: string[] | null
      compacted: boolean
      transcript: unknown
      compaction: unknown
    }>(
      sql`
        WITH latest AS (
          SELECT
            s.compaction,
            s.compaction ->> 'throughSessionId' AS through_id,
            (s.compaction ->> 'throughCompletedAt')::timestamptz AS through_completed_at
          FROM agent_sessions s
          WHERE s.workspace_id = ${workspaceId}
            AND s.stream_id = ${params.streamId}
            AND s.persona_id = ${params.personaId}
            AND s.compaction ->> 'throughCompletedAt' IS NOT NULL
          ORDER BY through_completed_at DESC, through_id DESC
          LIMIT 1
        ),
        chain AS (
          SELECT
            s.id, s.last_seen_sequence, s.sent_message_ids, s.completed_at,
            COALESCE(
              s.id = latest.through_id
                OR (s.completed_at, s.id) <= (latest.through_completed_at, latest.through_id),
              false
            ) AS compacted,
            latest.compaction
          FROM agent_sessions s
          LEFT JOIN latest ON true
          WHERE s.workspace_id = ${workspaceId}
            AND s.stream_id = ${params.streamId}
            AND s.persona_id = ${params.personaId}
            AND (
              (s.status = ${AgentSessionStatuses.COMPLETED} AND s.transcript IS NOT NULL)
              OR s.id = latest.through_id
            )
        )
        SELECT
          chain.id, to_jsonb(chain.completed_at) #>> '{}' AS completed_at,
          chain.last_seen_sequence, chain.sent_message_ids, chain.compacted, chain.compaction,
          CASE WHEN chain.compacted THEN NULL ELSE kept.transcript END AS transcript
        FROM chain
        JOIN agent_sessions kept ON kept.workspace_id = ${workspaceId} AND kept.id = chain.id
        ORDER BY chain.completed_at ASC, chain.id ASC
      `
    )
    const rows = result.rows.map((row) => ({
      id: row.id,
      completedAt: row.completed_at,
      lastSeenSequence: row.last_seen_sequence ? BigInt(row.last_seen_sequence) : null,
      sentMessageIds: row.sent_message_ids ?? [],
      compacted: row.compacted,
      transcript: row.transcript,
    }))
    const compaction = result.rows[0]?.compaction ? storedCompactionSchema.safeParse(result.rows[0].compaction) : null
    return {
      compaction: compaction?.success ? compaction.data : null,
      compactedSessions: rows
        .filter((row) => row.compacted)
        .map(({ id, completedAt, lastSeenSequence, sentMessageIds }) => ({
          id,
          completedAt,
          lastSeenSequence,
          sentMessageIds,
        })),
      sessions: rows
        .filter((row) => !row.compacted)
        .map(({ id, completedAt, lastSeenSequence, sentMessageIds, transcript }) => {
          const parsed = storedTranscriptSchema.safeParse(transcript)
          return { id, completedAt, lastSeenSequence, sentMessageIds, transcript: parsed.success ? parsed.data : null }
        }),
    }
  },

  async setCompaction(
    db: Querier,
    workspaceId: string,
    sessionId: string,
    compaction: SessionCompaction
  ): Promise<boolean> {
    const result = await db.query(
      sql`
        UPDATE agent_sessions
        SET compaction = ${serializeForIngest(compaction)}
        WHERE workspace_id = ${workspaceId}
          AND id = ${sessionId}
          AND status = ${AgentSessionStatuses.COMPLETED}
          AND compaction IS NULL
      `
    )
    return (result.rowCount ?? 0) > 0
  },

  async findSealedTranscriptsForReplay(
    db: Querier,
    workspaceId: string,
    params: { streamId: string; personaId: string; budgetBytes: number; limit: number }
  ): Promise<SealedTranscriptForReplay[]> {
    const result = await db.query<{
      id: string
      trigger_sequence: string | null
      sealed_transcript_ciphertext: Buffer
      sealed_transcript_envelope: EnclaveSealedMessage["envelope"]
    }>(
      sql`
        SELECT id, trigger_sequence, sealed_transcript_ciphertext, sealed_transcript_envelope
        FROM (
          SELECT
            s.id, s.completed_at, s.sealed_transcript_ciphertext, s.sealed_transcript_envelope,
            (
              SELECT m.sequence FROM messages m
              WHERE m.workspace_id = s.workspace_id AND m.id = s.trigger_message_id
            ) AS trigger_sequence,
            SUM(octet_length(s.sealed_transcript_ciphertext)) OVER (
              ORDER BY s.completed_at DESC, s.id DESC
            ) AS cumulative_bytes
          FROM agent_sessions s
          WHERE s.workspace_id = ${workspaceId}
            AND s.stream_id = ${params.streamId}
            AND s.persona_id = ${params.personaId}
            AND s.status = ${AgentSessionStatuses.COMPLETED}
            AND s.sealed_transcript_ciphertext IS NOT NULL
            AND s.sealed_transcript_envelope IS NOT NULL
        ) recent
        WHERE cumulative_bytes <= ${params.budgetBytes}
        ORDER BY completed_at DESC, id DESC
        LIMIT ${params.limit}
      `
    )
    return result.rows.map((row) => ({
      sessionId: row.id,
      triggerSequence: row.trigger_sequence === null ? null : BigInt(row.trigger_sequence),
      sealed: {
        ciphertext: row.sealed_transcript_ciphertext.toString("base64"),
        envelope: row.sealed_transcript_envelope,
      },
    }))
  },

  async findRecentDigestStepsByStream(
    db: Querier,
    workspaceId: string,
    params: { streamId: string; personaId: string; limit: number }
  ): Promise<RecentDigestStep[]> {
    const result = await db.query<StepRow & { session_created_at: Date; session_completed_at: Date | null }>(
      sql`
        SELECT
          st.id, st.session_id, st.step_number, st.step_type,
          st.content, st.content_ciphertext, st.content_envelope,
          st.sources, st.message_id, st.tokens_used, st.started_at, st.completed_at,
          s.created_at AS session_created_at,
          s.completed_at AS session_completed_at
        FROM agent_session_steps st
        JOIN agent_sessions s ON s.id = st.session_id AND st.workspace_id = s.workspace_id
        WHERE s.workspace_id = ${workspaceId}
          AND s.stream_id = ${params.streamId}
          AND s.persona_id = ${params.personaId}
          AND s.status = ${AgentSessionStatuses.COMPLETED}
          AND st.step_type = ${AgentStepTypes.TURN_DIGEST}
        ORDER BY s.created_at DESC, st.step_number DESC
        LIMIT ${params.limit}
      `
    )
    return result.rows.map((row) => ({
      step: mapRowToStep(row),
      sessionCreatedAt: row.session_created_at,
      sessionCompletedAt: row.session_completed_at,
    }))
  },
}
