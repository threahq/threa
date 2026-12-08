import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { OutboxRepository, PLATFORM_MIGRATIONS_DIR, getBackfill, runMigrations, sql } from "@threahq/backend-common"
import {
  RECORD_MIGRATIONS_DIR,
  RecordMessageRepository,
  RecordStreamRepository,
  RecordUserRepository,
  UserExternalIdentityRepository,
  createStreamAccess,
  findMemoryModeStream,
  parseMessagePayload,
  type RecordMessageCreatedPayload,
  type RecordStream,
} from "@threahq/record"
import {
  ConversationRepository,
  MEMORY_MIGRATIONS_DIR,
  MemoRepository,
  StubEmbeddingService,
  openMemoryHost,
  openStreamGate,
  registerMemoryBackfills,
} from "@threahq/memory"
import { AuthoredByKinds, KnowledgeTypes, MemoTypes } from "@threahq/types"
import { setupEmptyTestDatabase, setupIsolatedTestDatabase } from "./setup"

const MEMORY_TABLES = [
  "memos",
  "memo_pending_items",
  "memo_stream_state",
  "conversations",
  "message_conversation_state",
  "boundary_pending_messages",
]

const CONTRACT_COLUMNS: Record<string, string[]> = {
  users: ["id", "workspace_id", "name", "timezone", "locale"],
  streams: [
    "id",
    "workspace_id",
    "type",
    "root_stream_id",
    "parent_stream_id",
    "parent_anchor_id",
    "display_name",
    "slug",
    "visibility",
    "memory_mode",
    "created_by",
    "archived_at",
    "reply_count",
    "created_at",
  ],
  stream_members: ["workspace_id", "stream_id", "member_id"],
  messages: [
    "id",
    "workspace_id",
    "stream_id",
    "sequence",
    "author_id",
    "author_type",
    "content_json",
    "content_markdown",
    "metadata",
    "conversation_intent",
    "revision",
    "edited_at",
    "deleted_at",
    "created_at",
    "search_config",
    "search_vector",
    "embedding",
    "embedding_source_hash",
  ],
}

const CONTRACT_INDEXES = ["messages.idx_messages_search"]

const WHOLE_TABLES = [
  "user_external_identities",
  "outbox",
  "outbox_listeners",
  "outbox_dead_letters",
  "queue_messages",
  "queue_tokens",
  "cron_schedules",
  "cron_ticks",
  "batch_operation_leases",
  "backfill_runs",
  "backfill_chunks",
]

const TABLES = [...Object.keys(CONTRACT_COLUMNS), ...WHOLE_TABLES]

interface ColumnShape {
  type: string
  is_nullable: string
  column_default: string | null
  is_generated: string
  generation_expression: string | null
}

const COLUMN_TYPE_JOIN = `JOIN pg_attribute a
  ON a.attrelid = format('%I.%I', col.table_schema, col.table_name)::regclass AND a.attname = col.column_name`

async function columnsOf(pool: Pool): Promise<Map<string, ColumnShape>> {
  const result = await pool.query<ColumnShape & { table_name: string; column_name: string }>(
    `SELECT col.table_name, col.column_name, format_type(a.atttypid, a.atttypmod) AS type, col.is_nullable,
            col.column_default, col.is_generated, col.generation_expression
     FROM information_schema.columns col ${COLUMN_TYPE_JOIN}
     WHERE col.table_schema = 'public' AND col.table_name = ANY($1)`,
    [TABLES]
  )
  return new Map(
    result.rows.map(
      ({ table_name, column_name, type, is_nullable, column_default, is_generated, generation_expression }) => [
        `${table_name}.${column_name}`,
        { type, is_nullable, column_default, is_generated, generation_expression },
      ]
    )
  )
}

async function indexesOf(pool: Pool): Promise<Map<string, string>> {
  const result = await pool.query<{ tablename: string; indexname: string; indexdef: string }>(
    `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1)`,
    [TABLES]
  )
  return new Map(result.rows.map((row) => [`${row.tablename}.${row.indexname}`, row.indexdef]))
}

function tableOf(key: string): string {
  return key.slice(0, key.indexOf("."))
}

/**
 * Each memory table's columns, indexes, constraints and triggers, plus every function the standalone schema defines
 * or a memory-table trigger calls, keyed so the two schemas compare entry by entry.
 */
async function memorySchemaOf(
  pool: Pool
): Promise<{ entries: Map<string, string>; definedFunctions: string[]; triggerFunctions: string[] }> {
  const [columns, indexes, constraints, triggers, functions] = await Promise.all([
    pool.query<{ key: string; def: string }>(
      `SELECT col.table_name || '.' || col.column_name AS key,
              json_build_array(format_type(a.atttypid, a.atttypmod), col.is_nullable, col.column_default,
                               col.is_generated, col.generation_expression)::text AS def
       FROM information_schema.columns col ${COLUMN_TYPE_JOIN}
       WHERE col.table_schema = 'public' AND col.table_name = ANY($1)`,
      [MEMORY_TABLES]
    ),
    pool.query<{ key: string; def: string }>(
      `SELECT tablename || '.' || indexname AS key, indexdef AS def
       FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1)`,
      [MEMORY_TABLES]
    ),
    pool.query<{ key: string; def: string }>(
      `SELECT r.relname || '.' || c.conname AS key, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid
       WHERE r.relnamespace = 'public'::regnamespace AND r.relname = ANY($1)`,
      [MEMORY_TABLES]
    ),
    pool.query<{ key: string; def: string; function_name: string }>(
      `SELECT r.relname || '.' || t.tgname AS key, pg_get_triggerdef(t.oid) AS def, t.tgfoid::regproc::text AS function_name
       FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid
       WHERE NOT t.tgisinternal AND r.relnamespace = 'public'::regnamespace AND r.relname = ANY($1)`,
      [MEMORY_TABLES]
    ),
    pool.query<{ key: string; def: string }>(`
      SELECT p.proname AS key, pg_get_functiondef(p.oid) AS def
      FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
    `),
  ])
  const entries = new Map<string, string>()
  for (const [kind, rows] of [
    ["column", columns.rows],
    ["index", indexes.rows],
    ["constraint", constraints.rows],
    ["trigger", triggers.rows],
    ["function", functions.rows],
  ] as const) {
    for (const row of rows) entries.set(`${kind} ${row.key}`, row.def)
  }
  return {
    entries,
    definedFunctions: functions.rows.map((row) => row.key),
    triggerFunctions: triggers.rows.map((row) => row.function_name.replace(/^public\./, "")),
  }
}

describe("slim migration sets agree with Threa's schema", () => {
  let threa: { pool: Pool; cleanup: () => Promise<void> }
  let slim: Pool
  let cleanupSlim: () => Promise<void>

  beforeAll(async () => {
    threa = await setupIsolatedTestDatabase("schema_agreement")
    const standalone = await setupEmptyTestDatabase("schema_agreement_slim")
    slim = standalone.pool
    cleanupSlim = standalone.cleanup
    await runMigrations(slim, [PLATFORM_MIGRATIONS_DIR, RECORD_MIGRATIONS_DIR, MEMORY_MIGRATIONS_DIR])
  }, 120_000)

  afterAll(async () => {
    await cleanupSlim?.()
    await threa?.cleanup()
  })

  test("should build every contract and platform column, and each index it creates, exactly as Threa has it, on plain Postgres", async () => {
    const [threaColumns, slimColumns, threaIndexes, slimIndexes, slimExtensions] = await Promise.all([
      columnsOf(threa.pool),
      columnsOf(slim),
      indexesOf(threa.pool),
      indexesOf(slim),
      slim.query<{ extname: string }>("SELECT extname FROM pg_extension ORDER BY extname"),
    ])

    const expectedColumns = new Set([
      ...Object.entries(CONTRACT_COLUMNS).flatMap(([table, columns]) => columns.map((column) => `${table}.${column}`)),
      ...[...threaColumns.keys(), ...slimColumns.keys()].filter((key) => WHOLE_TABLES.includes(tableOf(key))),
    ])
    const columnDiff = [...new Set([...expectedColumns, ...slimColumns.keys()])].sort().flatMap((column) => {
      const threaShape = expectedColumns.has(column) ? (threaColumns.get(column) ?? null) : "not a contract column"
      const slimShape = slimColumns.get(column) ?? null
      return JSON.stringify(threaShape) === JSON.stringify(slimShape)
        ? []
        : [{ column, threa: threaShape, slim: slimShape }]
    })

    const comparedIndexes = new Set([
      ...CONTRACT_INDEXES,
      ...slimIndexes.keys(),
      ...[...threaIndexes.keys()].filter((key) => WHOLE_TABLES.includes(tableOf(key))),
    ])
    const indexDiff = [...comparedIndexes].sort().flatMap((index) => {
      const threaDef = threaIndexes.get(index) ?? null
      const slimDef = slimIndexes.get(index) ?? null
      return threaDef === slimDef ? [] : [{ index, threa: threaDef, slim: slimDef }]
    })

    expect({
      columns: columnDiff,
      indexes: indexDiff,
      extensions: slimExtensions.rows.map((row) => row.extname),
    }).toEqual({ columns: [], indexes: [], extensions: ["plpgsql", "vector"] })
  })

  test("should build every memory table's columns, indexes, constraints, triggers and the functions they use exactly as Threa has them", async () => {
    const [threaSchema, slimSchema] = await Promise.all([memorySchemaOf(threa.pool), memorySchemaOf(slim)])
    const compared = [
      ...new Set([
        ...[...threaSchema.entries.keys(), ...slimSchema.entries.keys()].filter((key) => !key.startsWith("function ")),
        ...[...slimSchema.definedFunctions, ...slimSchema.triggerFunctions, ...threaSchema.triggerFunctions].map(
          (name) => `function ${name}`
        ),
      ]),
    ].sort()
    const diff = compared.flatMap((key) => {
      const threaDef = threaSchema.entries.get(key) ?? null
      const slimDef = slimSchema.entries.get(key) ?? null
      return threaDef === slimDef ? [] : [{ key, threa: threaDef, slim: slimDef }]
    })

    expect({ compared: compared.length > 0, diff }).toEqual({ compared: true, diff: [] })
  })

  test("should run the memory engine's memo and conversation queries on the standalone schema with the open host", async () => {
    const ws = "ws_memory_slim"
    await slim.query(`
      INSERT INTO users (id, workspace_id, name) VALUES ('usr_member', 'ws_memory_slim', 'Member'), ('usr_outsider', 'ws_memory_slim', 'Outsider');
      INSERT INTO streams (id, workspace_id, type, created_by, reply_count)
      VALUES ('stream_room', 'ws_memory_slim', 'channel', 'usr_member', 0);
      INSERT INTO stream_members (workspace_id, stream_id, member_id) VALUES ('ws_memory_slim', 'stream_room', 'usr_member');
      INSERT INTO messages (id, workspace_id, stream_id, sequence, author_id, author_type, content_json, content_markdown)
      VALUES ('msg_plan', 'ws_memory_slim', 'stream_room', 1, 'usr_member', 'user', '{"type":"doc"}', 'we ship the harbour release on friday');
    `)
    const conversation = await ConversationRepository.insert(slim, {
      id: "conv_plan",
      streamId: "stream_room",
      workspaceId: ws,
      topicSummary: "Harbour release",
    })
    await ConversationRepository.addPrimaryMessage(slim, ws, conversation.id, "msg_plan", "usr_member")
    await MemoRepository.insert(slim, {
      id: "memo_plan",
      workspaceId: ws,
      memoType: MemoTypes.CONVERSATION,
      sourceConversationId: conversation.id,
      title: "Harbour release ships friday",
      abstract: "The team ships the harbour release on friday.",
      sourceMessageIds: ["msg_plan"],
      participantIds: ["usr_member"],
      knowledgeType: KnowledgeTypes.DECISION,
      authoredByKind: AuthoredByKinds.AGENT,
      sourceStreamIds: ["stream_room"],
    })
    await MemoRepository.insert(slim, {
      id: "memo_message",
      workspaceId: ws,
      memoType: MemoTypes.MESSAGE,
      sourceMessageId: "msg_plan",
      title: "Release day",
      abstract: "Friday.",
      sourceMessageIds: ["msg_plan"],
      participantIds: ["usr_member"],
      knowledgeType: KnowledgeTypes.CONTEXT,
    })
    await slim.query(
      "UPDATE messages SET edited_at = NOW() + INTERVAL '1 minute' WHERE workspace_id = $1 AND id = 'msg_plan'",
      [ws]
    )
    const search = (userId: string) =>
      MemoRepository.fullTextSearch(slim, openMemoryHost, {
        workspaceId: ws,
        query: "harbour",
        filters: { audiences: [{ kind: "users", userIds: [userId] }] },
      })

    expect({
      conversations: (await ConversationRepository.findByStream(slim, ws, "stream_room")).map((row) => [
        row.id,
        row.messageIds,
      ]),
      versions: await ConversationRepository.listSharedVersions(slim, ws, ["stream_room"]),
      memberSearch: (await search("usr_member")).map((result) => [result.memo.id, result.sourceStream?.id]),
      outsiderSearch: (await search("usr_outsider")).map((result) => result.memo.id),
      citingEdited: (
        await MemoRepository.findActiveMessageMemosCitingEdited(slim, openMemoryHost, ws, ["msg_plan"], null, [])
      ).map((memo) => memo.id),
    }).toEqual({
      conversations: [["conv_plan", ["msg_plan"]]],
      versions: [{ id: "conv_plan", version: 1 }],
      memberSearch: [["memo_plan", "stream_room"]],
      outsiderSearch: [],
      citingEdited: ["memo_message"],
    })
  })

  test("should plan every backfill memory registers on the standalone schema", async () => {
    const ws = "ws_memory_backfill"
    await slim.query(`
      INSERT INTO memos (id, workspace_id, memo_type, source_message_id, title, abstract, source_message_ids, participant_ids, knowledge_type)
      VALUES ('memo_legacy', 'ws_memory_backfill', 'message', 'msg_legacy', 'Legacy', 'Written before search config and spans.', '{msg_legacy}', '{}', 'context');
      INSERT INTO conversations (id, stream_id, workspace_id, message_ids, topic_summary)
      VALUES ('conv_legacy', 'stream_legacy', 'ws_memory_backfill', '{msg_legacy}', 'Legacy topic');
      INSERT INTO streams (id, workspace_id, type, created_by, reply_count)
      VALUES ('stream_legacy', 'ws_memory_backfill', 'channel', 'usr_legacy', 0);
      INSERT INTO messages (id, workspace_id, stream_id, sequence, author_id, author_type, content_json, content_markdown)
      VALUES ('msg_legacy', 'ws_memory_backfill', 'stream_legacy', 1, 'usr_legacy', 'user', '{"type":"doc"}', 'written before search config and embeddings');
    `)
    registerMemoryBackfills({ embeddingService: new StubEmbeddingService(), streams: openStreamGate })
    const names = [
      "memo-search-config",
      "memo-source-span",
      "conversation-embeddings",
      "message-search-config",
      "message-embeddings-context",
    ]
    const plans: Record<string, unknown> = {}
    for (const name of names) {
      const backfill = getBackfill(name)
      plans[name] = backfill ? await backfill.plan({ pool: slim }, ws) : "not registered"
    }

    expect(plans).toEqual({
      "memo-search-config": [{ ids: ["memo_legacy"] }],
      "memo-source-span": [{ ids: ["memo_legacy"] }],
      "conversation-embeddings": [{ ids: ["conv_legacy"] }],
      "message-search-config": [{ ids: ["msg_legacy"] }],
      "message-embeddings-context": [{ ids: ["msg_legacy"] }],
    })
  })

  test("should run every record read, the access rule and the message outbox contract on the slim schema alone", async () => {
    const ws = "ws_slim"
    await slim.query(`
      INSERT INTO users (id, workspace_id, name) VALUES ('usr_member', 'ws_slim', 'Member'), ('usr_outsider', 'ws_slim', 'Outsider');
      INSERT INTO streams (id, workspace_id, type, root_stream_id, parent_stream_id, parent_anchor_id, created_by, reply_count)
      VALUES ('stream_channel', 'ws_slim', 'channel', NULL, NULL, NULL, 'usr_member', 0),
             ('stream_thread', 'ws_slim', 'thread', 'stream_channel', 'stream_channel', 'msg_anchor', 'usr_member', 1);
      INSERT INTO stream_members (workspace_id, stream_id, member_id) VALUES ('ws_slim', 'stream_channel', 'usr_member');
      INSERT INTO messages (id, workspace_id, stream_id, sequence, author_id, author_type, content_json, content_markdown)
      VALUES ('msg_anchor', 'ws_slim', 'stream_channel', 1, 'usr_member', 'user', '{"type":"doc"}', 'anchor'),
             ('msg_second', 'ws_slim', 'stream_channel', 2, 'usr_member', 'user', '{"type":"doc"}', 'second'),
             ('msg_reply', 'ws_slim', 'stream_thread', 1, 'usr_member', 'user', '{"type":"doc"}', 'reply');
    `)
    const access = createStreamAccess<RecordStream>({
      streams: RecordStreamRepository,
      viewerLacksOpenReadSql: () => sql`FALSE`,
      anyUserLacksOpenReadSql: () => sql`FALSE`,
      findUsersLackingOpenRead: async () => new Set(),
      extraReadLegSql: () => sql`FALSE`,
      boundAliases: [],
    })
    const identity = { provider: "chat", externalTeamId: "T1", externalUserId: "U1", userId: "usr_member" }
    await UserExternalIdentityRepository.insertManyIfAbsent(slim, ws, [identity])
    const written: RecordMessageCreatedPayload = {
      workspaceId: ws,
      streamId: "stream_thread",
      event: {
        id: "event_1",
        sequence: 1n,
        actorType: "user",
        actorId: "usr_member",
        payload: { messageId: "msg_reply", contentMarkdown: "reply", contentJson: { type: "doc" } },
      },
    }
    const outboxEvent = await OutboxRepository.insert(slim, "message:created", written)
    const ids = (messages: Iterable<{ id: string }>) => [...messages].map((message) => message.id)

    expect({
      streams: ids(await RecordStreamRepository.findByIds(slim, ws, ["stream_channel", "stream_thread"])).sort(),
      memoryModeStream: (await findMemoryModeStream(slim, ws, "stream_thread"))?.id,
      anchorsWithReplies: [
        ...(await RecordStreamRepository.findAnchorsWithReplies(slim, ws, "stream_channel", [
          "msg_anchor",
          "msg_second",
        ])),
      ],
      byId: (await RecordMessageRepository.findByIdForUpdate(slim, ws, "msg_reply"))?.id,
      byIds: [...(await RecordMessageRepository.findByIds(slim, ws, ["msg_anchor", "msg_reply"])).keys()].sort(),
      byIdsForUpdate: ids(await RecordMessageRepository.findByIdsForUpdate(slim, ws, ["msg_second", "msg_anchor"])),
      inStreams: [
        ...(
          await RecordMessageRepository.findByIdsInStreams(slim, ws, ["msg_anchor", "msg_reply"], ["stream_channel"])
        ).keys(),
      ],
      surrounding: ids(await RecordMessageRepository.findSurrounding(slim, ws, "msg_second", "stream_channel", 5, 5)),
      threadMessages: [
        ...(
          await RecordMessageRepository.findThreadMessages(slim, ws, ["msg_anchor"], {
            minReplies: 1,
            maxReplies: 5,
            maxChars: 1000,
            sentBy: new Date(),
          })
        ).entries(),
      ].map(([anchor, messages]) => [anchor, ids(messages)]),
      threadTrees: (await RecordMessageRepository.findThreadTrees(slim, ws, ["msg_anchor"])).map((row) => [
        row.id,
        row.anchorId,
        row.depth,
      ]),
      users: ids(await RecordUserRepository.findByIds(slim, ws, ["usr_member", "usr_outsider"])).sort(),
      memberReads: [
        ...(await access.listAccessibleStreamIds(slim, ws, "usr_member", ["stream_channel", "stream_thread"])),
      ].sort(),
      outsiderReads: [
        ...(await access.listAccessibleStreamIds(slim, ws, "usr_outsider", ["stream_channel", "stream_thread"])),
      ],
      threadReaders: [
        ...(await access.listUsersWithStreamAccess(slim, ws, "stream_thread", ["usr_member", "usr_outsider"])),
      ],
      identities: await UserExternalIdentityRepository.findByIdentities(slim, ws, [identity]),
      outbox: (await OutboxRepository.fetchAfterId(slim, outboxEvent.id - 1n)).map((event) =>
        parseMessagePayload(event.payload)
      ),
    }).toEqual({
      streams: ["stream_channel", "stream_thread"],
      memoryModeStream: "stream_channel",
      anchorsWithReplies: ["msg_anchor"],
      byId: "msg_reply",
      byIds: ["msg_anchor", "msg_reply"],
      byIdsForUpdate: ["msg_anchor", "msg_second"],
      inStreams: ["msg_anchor"],
      surrounding: ["msg_anchor", "msg_second"],
      threadMessages: [["msg_anchor", ["msg_reply"]]],
      threadTrees: [["msg_reply", "msg_anchor", 1]],
      users: ["usr_member", "usr_outsider"],
      memberReads: ["stream_channel", "stream_thread"],
      outsiderReads: [],
      threadReaders: ["usr_member"],
      identities: [identity],
      outbox: [
        {
          workspaceId: ws,
          streamId: "stream_thread",
          event: {
            id: "event_1",
            sequence: "1",
            actorType: "user",
            actorId: "usr_member",
            payload: { messageId: "msg_reply", contentMarkdown: "reply", contentJson: { type: "doc" }, metadata: {} },
          },
        },
      ],
    })
  })
})
