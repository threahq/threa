import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import type { Pool } from "pg"
import { THREA_MIGRATION_DIRS } from "../../src/db/migrations"
import { setupIsolatedTestDatabase } from "./setup"

/** Keys re-keyed to lead with workspace_id under their original names, each pinned to its final definition. */
const CONTRACTED_KEYS: Record<string, { primary: boolean; def: string }> = {
  streams_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX streams_pkey ON public.streams USING btree (workspace_id, id)",
  },
  idx_streams_thread_anchor_typed: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_streams_thread_anchor_typed ON public.streams USING btree (workspace_id, parent_stream_id, parent_anchor_id) WHERE ((parent_anchor_id IS NOT NULL) AND (type = 'thread'::text))",
  },
  stream_events_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_events_pkey ON public.stream_events USING btree (workspace_id, id)",
  },
  stream_events_stream_id_sequence_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX stream_events_stream_id_sequence_key ON public.stream_events USING btree (workspace_id, stream_id, sequence)",
  },
  idx_stream_events_stream_broadcast_seq: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_stream_events_stream_broadcast_seq ON public.stream_events USING btree (workspace_id, stream_id, broadcast_sequence) WHERE (broadcast_sequence IS NOT NULL)",
  },
  messages_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX messages_pkey ON public.messages USING btree (workspace_id, id)",
  },
  messages_stream_id_client_message_id_unique: {
    primary: false,
    def: "CREATE UNIQUE INDEX messages_stream_id_client_message_id_unique ON public.messages USING btree (workspace_id, stream_id, client_message_id) WHERE (client_message_id IS NOT NULL)",
  },
  reactions_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX reactions_pkey ON public.reactions USING btree (workspace_id, message_id, user_id, emoji)",
  },
  attachments_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX attachments_pkey ON public.attachments USING btree (workspace_id, id)",
  },
  users_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX users_pkey ON public.users USING btree (workspace_id, id)",
  },
  stream_members_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_members_pkey ON public.stream_members USING btree (workspace_id, stream_id, member_id)",
  },
  stream_sequences_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_sequences_pkey ON public.stream_sequences USING btree (workspace_id, stream_id)",
  },
  stream_policies_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_policies_pkey ON public.stream_policies USING btree (workspace_id, stream_id)",
  },
  idx_stream_briefs_stream: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_stream_briefs_stream ON public.stream_briefs USING btree (workspace_id, stream_id)",
  },
  idx_sca_stream_intent_unique: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_sca_stream_intent_unique ON public.stream_context_attachments USING btree (workspace_id, stream_id, intent)",
  },
  stream_persona_participants_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_persona_participants_pkey ON public.stream_persona_participants USING btree (workspace_id, stream_id, persona_id)",
  },
  stream_persona_roster_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_persona_roster_pkey ON public.stream_persona_roster USING btree (workspace_id, stream_id, persona_id)",
  },
  e2e_streams_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX e2e_streams_pkey ON public.e2e_streams USING btree (workspace_id, stream_id)",
  },
  idx_agent_conversation_summaries_stream_persona: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_agent_conversation_summaries_stream_persona ON public.agent_conversation_summaries USING btree (workspace_id, stream_id, persona_id)",
  },
  idx_agent_sessions_one_running_per_actor: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_agent_sessions_one_running_per_actor ON public.agent_sessions USING btree (workspace_id, stream_id, persona_id) WHERE (status = 'running'::text)",
  },
  idx_subagent_runs_one_active: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_subagent_runs_one_active ON public.subagent_runs USING btree (workspace_id, scope_stream_id) WHERE (status = 'active'::text)",
  },
  message_versions_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX message_versions_pkey ON public.message_versions USING btree (workspace_id, id)",
  },
  idx_message_versions_message_seq: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_message_versions_message_seq ON public.message_versions USING btree (workspace_id, message_id, version_number)",
  },
  message_compose_traces_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX message_compose_traces_pkey ON public.message_compose_traces USING btree (workspace_id, message_id)",
  },
  message_conversation_state_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX message_conversation_state_pkey ON public.message_conversation_state USING btree (workspace_id, message_id)",
  },
  researcher_cache_message_id_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX researcher_cache_message_id_key ON public.researcher_cache USING btree (workspace_id, message_id)",
  },
  conversations_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX conversations_pkey ON public.conversations USING btree (workspace_id, id)",
  },
  memos_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX memos_pkey ON public.memos USING btree (workspace_id, id)",
  },
  link_previews_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX link_previews_pkey ON public.link_previews USING btree (workspace_id, id)",
  },
  attachment_references_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX attachment_references_pkey ON public.attachment_references USING btree (workspace_id, id)",
  },
  attachment_references_pair_idx: {
    primary: false,
    def: "CREATE UNIQUE INDEX attachment_references_pair_idx ON public.attachment_references USING btree (workspace_id, attachment_id, message_id)",
  },
  attachment_extractions_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX attachment_extractions_pkey ON public.attachment_extractions USING btree (workspace_id, id)",
  },
  attachment_extractions_attachment_id_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX attachment_extractions_attachment_id_key ON public.attachment_extractions USING btree (workspace_id, attachment_id)",
  },
  attachment_uploads_attachment_id_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX attachment_uploads_attachment_id_key ON public.attachment_uploads USING btree (workspace_id, attachment_id)",
  },
  pdf_page_extractions_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX pdf_page_extractions_pkey ON public.pdf_page_extractions USING btree (workspace_id, id)",
  },
  pdf_page_extractions_attachment_id_page_number_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX pdf_page_extractions_attachment_id_page_number_key ON public.pdf_page_extractions USING btree (workspace_id, attachment_id, page_number)",
  },
  pdf_processing_jobs_attachment_id_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX pdf_processing_jobs_attachment_id_key ON public.pdf_processing_jobs USING btree (workspace_id, attachment_id)",
  },
  video_transcode_jobs_attachment_id_key: {
    primary: false,
    def: "CREATE UNIQUE INDEX video_transcode_jobs_attachment_id_key ON public.video_transcode_jobs USING btree (workspace_id, attachment_id)",
  },
  persona_attachments_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX persona_attachments_pkey ON public.persona_attachments USING btree (workspace_id, attachment_id)",
  },
  stream_read_state_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_read_state_pkey ON public.stream_read_state USING btree (workspace_id, stream_id, user_id)",
  },
  stream_member_message_reads_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX stream_member_message_reads_pkey ON public.stream_member_message_reads USING btree (workspace_id, stream_id, member_id, message_id)",
  },
  board_hidden_conversations_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX board_hidden_conversations_pkey ON public.board_hidden_conversations USING btree (workspace_id, conversation_id, user_id)",
  },
  board_muted_streams_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX board_muted_streams_pkey ON public.board_muted_streams USING btree (workspace_id, stream_id, user_id)",
  },
  idx_user_activity_dedup_non_reaction: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_user_activity_dedup_non_reaction ON public.user_activity USING btree (workspace_id, user_id, message_id, activity_type, actor_id) WHERE (activity_type <> ALL (ARRAY['reaction'::text, 'saved_reminder'::text]))",
  },
  idx_user_activity_dedup_reaction: {
    primary: false,
    def: "CREATE UNIQUE INDEX idx_user_activity_dedup_reaction ON public.user_activity USING btree (workspace_id, user_id, message_id, actor_id, emoji) WHERE (activity_type = 'reaction'::text)",
  },
  user_preference_overrides_pkey: {
    primary: true,
    def: "CREATE UNIQUE INDEX user_preference_overrides_pkey ON public.user_preference_overrides USING btree (workspace_id, user_id, key)",
  },
}

/** Unique keys that stay without a leading workspace_id, each with its reason. */
const EXEMPT_KEYS: Record<string, string> = {
  access_log_pkey: "partition key carries occurred_at; ids are generated locally (accessLogId)",
  agent_session_steps_client_step_id_key: "keyed by session id; sessions are created locally, never copied",
  agent_session_steps_session_id_step_number_key: "keyed by session id; sessions are created locally, never copied",
  command_dispatches_pkey: "command ids are generated per dispatch in this workspace (generateCommandId)",
  unique_schedule_execution: "keyed by schedule id; schedules are workspace-local or system-wide, never copied",
  push_deliveries_plan_id_subscription_id_key:
    "plan ids are generated per fan-out (pushDeliveryPlanId); subscriptions are workspace-local",
  idx_push_receipts_token_hash: "hash of a random receipt token minted per delivery (newReceiptToken)",
  sandbox_session_tokens_hash_idx:
    "hash of a random session token; looked up by hash alone before the workspace is known",
  idx_user_api_keys_hash: "hash of a random key minted locally (randomBytes); the key identifies its workspace",
  idx_workspace_invitations_token_hash:
    "hash of a random invitation token; looked up by hash alone before the workspace is known",
  idx_sync_log_outbox_event: "outbox event ids come from one global BIGINT sequence",
  idx_workspace_invitations_parent_email: "parent_link_id is an invitation id generated in this workspace",
  backfill_runs_backfill_name_workspace_id_key: "code-defined backfill name plus workspace_id; no copied id in the key",
  cron_schedules_queue_workspace_key:
    "code-defined queue name plus workspace_id (NULL when system-wide); no copied id in the key",
}

const MIGRATION_FILES = THREA_MIGRATION_DIRS.flatMap((dir) => readdirSync(dir).map((file) => path.join(dir, file)))
const STREAM_MEMBERS_MIGRATION_SUFFIX = "_workspace_leading_keys_contract_stream_members.sql"
const LOCK_TIMEOUT_LINE = "SET LOCAL lock_timeout = '5s';"

describe("workspace-leading keys", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("workspace_leading_keys")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 30_000)

  afterAll(async () => {
    await cleanup()
  }, 30_000)

  test("should keep each contracted key under its old name leading with workspace_id when the contract migrations have run", async () => {
    const result = await pool.query<{ name: string; def: string; primary: boolean }>(
      `
      SELECT i.relname AS name, pg_get_indexdef(i.oid) AS def, ix.indisprimary AS primary
      FROM pg_class i
      JOIN pg_index ix ON ix.indexrelid = i.oid
      JOIN pg_namespace n ON n.oid = i.relnamespace
      WHERE n.nspname = 'public' AND i.relname = ANY($1)
    `,
      [Object.keys(CONTRACTED_KEYS)]
    )

    expect(Object.fromEntries(result.rows.map((row) => [row.name, { primary: row.primary, def: row.def }]))).toEqual(
      CONTRACTED_KEYS
    )
  })

  test("should leave no _ws index or duplicate users key behind when the contract migrations have run", async () => {
    const result = await pool.query<{ name: string }>(`
      SELECT i.relname AS name
      FROM pg_class i
      JOIN pg_namespace n ON n.oid = i.relnamespace
      WHERE n.nspname = 'public' AND i.relkind = 'i' AND (i.relname LIKE '%\\_ws' OR i.relname = 'users_id_key')
      ORDER BY i.relname
    `)

    expect(result.rows).toEqual([])
  })

  test("should list every non-workspace-leading unique key in exactly one list when a table carries workspace_id", async () => {
    const result = await pool.query<{ name: string; skipped: boolean }>(`
      -- Plain (id) primary keys are skipped as locally generated; a table whose ids are copied across
      -- workspaces leads its key with workspace_id and lists it in CONTRACTED_KEYS.
      SELECT i.relname AS name,
             (ix.indkey[0] = wa.attnum)
               OR (ix.indisprimary AND ix.indnkeyatts = 1 AND fa.attname = 'id') AS skipped
      FROM pg_index ix
      JOIN pg_class i ON i.oid = ix.indexrelid
      JOIN pg_class c ON c.oid = ix.indrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute wa ON wa.attrelid = c.oid AND wa.attname = 'workspace_id' AND NOT wa.attisdropped
      LEFT JOIN pg_attribute fa ON fa.attrelid = c.oid AND fa.attnum = ix.indkey[0]
      WHERE ix.indisunique AND n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
    `)
    const existing = new Set(result.rows.map((row) => row.name))
    const lists: Record<string, Set<string>> = {
      CONTRACTED_KEYS: new Set(Object.keys(CONTRACTED_KEYS)),
      EXEMPT_KEYS: new Set(Object.keys(EXEMPT_KEYS)),
    }
    const listsNaming = (name: string) =>
      Object.entries(lists)
        .filter(([, names]) => names.has(name))
        .map(([list]) => list)

    const violations = [
      ...result.rows
        .filter((row) => !row.skipped && listsNaming(row.name).length === 0)
        .map((row) => ({ key: row.name, problem: "leads without workspace_id and is in no list" })),
      ...[...new Set(Object.values(lists).flatMap((names) => [...names]))].flatMap((name) => {
        const named = listsNaming(name)
        return [
          ...(existing.has(name) ? [] : [{ key: name, problem: "listed but no such unique key exists" }]),
          ...(named.length > 1 ? [{ key: name, problem: `listed in ${named.join(" and ")}` }] : []),
        ]
      }),
    ]

    expect(violations).toEqual([])
  })

  test("should open every key and bridge migration with SET LOCAL lock_timeout when it takes a table lock", () => {
    const openingLines = Object.fromEntries(
      MIGRATION_FILES.filter(
        (file) => file.includes("_workspace_leading_keys_") || file.includes("_workspace_id_bridge_drop_")
      ).map((file) => [path.basename(file), readFileSync(file, "utf8").split("\n")[0]])
    )

    expect(openingLines).toEqual(Object.fromEntries(Object.keys(openingLines).map((file) => [file, LOCK_TIMEOUT_LINE])))
  })

  test("should abort the migration with a lock timeout when the table is locked and leave the session setting untouched", async () => {
    const migrationFile = MIGRATION_FILES.find((file) => file.endsWith(STREAM_MEMBERS_MIGRATION_SUFFIX))
    expect(migrationFile).toBeDefined()
    const migrationSql = readFileSync(migrationFile!, "utf8")
    // The 5s value is pinned by the test above; waiting it out here only proves Postgres keeps time.
    const shortTimeoutSql = migrationSql.replace(LOCK_TIMEOUT_LINE, "SET LOCAL lock_timeout = '200ms';")
    await pool.query(`
      ALTER TABLE stream_members DROP CONSTRAINT stream_members_pkey;
      ALTER TABLE stream_members ADD CONSTRAINT stream_members_pkey PRIMARY KEY (stream_id, member_id);
      CREATE UNIQUE INDEX stream_members_pkey_ws ON stream_members (workspace_id, stream_id, member_id);
    `)

    const holder = await pool.connect()
    const migrator = await pool.connect()
    let holding = false
    try {
      await holder.query("BEGIN")
      holding = true
      await holder.query("LOCK TABLE stream_members IN ROW EXCLUSIVE MODE")

      await migrator.query("SET statement_timeout = '20s'")
      const before = (await migrator.query<{ lock_timeout: string }>("SHOW lock_timeout")).rows[0].lock_timeout
      const startedAt = Date.now()
      const failure = await migrator.query(shortTimeoutSql).then(
        () => null,
        (error: { code?: string }) => error
      )
      const elapsedMs = Date.now() - startedAt

      expect({
        shortened: shortTimeoutSql !== migrationSql,
        sqlstate: failure?.code,
        waitedAboutTheLockTimeout: elapsedMs >= 150 && elapsedMs < 15_000,
      }).toEqual({
        shortened: true,
        sqlstate: "55P03",
        waitedAboutTheLockTimeout: true,
      })

      await holder.query("ROLLBACK")
      holding = false
      await migrator.query(migrationSql)

      const key = await pool.query<{ def: string; primary: boolean }>(
        `SELECT pg_get_indexdef(i.oid) AS def, ix.indisprimary AS primary FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid WHERE i.relname = 'stream_members_pkey'`
      )
      const after = (await migrator.query<{ lock_timeout: string }>("SHOW lock_timeout")).rows[0].lock_timeout
      expect({ key: key.rows, lockTimeout: after }).toEqual({
        key: [CONTRACTED_KEYS.stream_members_pkey],
        lockTimeout: before,
      })
    } finally {
      if (holding) await holder.query("ROLLBACK").catch(() => undefined)
      holder.release()
      migrator.release()
    }
  }, 30_000)
})
