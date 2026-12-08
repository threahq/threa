import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Pool } from "pg"
import { OutboxRepository, PLATFORM_MIGRATIONS_DIR, runMigrations, sql } from "@threahq/backend-common"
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
import { createDatabasePool } from "../../src/db"
import { trackIsolatedTestDatabase } from "../setup"
import { dropTestDatabase, getTestDatabaseTarget, quoteDatabaseIdentifier, testDatabaseUrl } from "../test-database"
import { setupIsolatedTestDatabase } from "./setup"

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
    "edited_at",
    "deleted_at",
    "created_at",
  ],
}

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
  udt_name: string
  is_nullable: string
  column_default: string | null
}

async function columnsOf(pool: Pool): Promise<Map<string, ColumnShape>> {
  const result = await pool.query<ColumnShape & { table_name: string; column_name: string }>(
    `SELECT table_name, column_name, udt_name, is_nullable, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1)`,
    [TABLES]
  )
  return new Map(
    result.rows.map(({ table_name, column_name, udt_name, is_nullable, column_default }) => [
      `${table_name}.${column_name}`,
      { udt_name, is_nullable, column_default },
    ])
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

describe("slim migration sets agree with Threa's schema", () => {
  let threa: { pool: Pool; cleanup: () => Promise<void> }
  let slim: Pool
  let slimName: string
  let untrackSlim: () => void

  beforeAll(async () => {
    threa = await setupIsolatedTestDatabase("schema_agreement")
    slimName = `threa_test_slim_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
    const admin = new Pool({ connectionString: getTestDatabaseTarget().adminUrl })
    try {
      await admin.query(`CREATE DATABASE ${quoteDatabaseIdentifier(slimName)}`)
    } finally {
      await admin.end()
    }
    untrackSlim = trackIsolatedTestDatabase(slimName)
    slim = createDatabasePool(testDatabaseUrl(slimName))
    await runMigrations(slim, [PLATFORM_MIGRATIONS_DIR, RECORD_MIGRATIONS_DIR])
  }, 120_000)

  afterAll(async () => {
    await slim?.end()
    if (slimName) {
      await dropTestDatabase(slimName)
      untrackSlim?.()
    }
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
    }).toEqual({ columns: [], indexes: [], extensions: ["plpgsql"] })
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
