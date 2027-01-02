import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import type { Pool, PoolClient } from "pg"
import * as webpush from "web-push"
import { randomBytes } from "node:crypto"
import { AgentSessionStatuses, AgentStepTypes, AuthorTypes, StreamTypes, Visibilities } from "@threahq/types"
import {
  DisabledAnalyticsReporter,
  MissingDbScopeError,
  createDatabasePool,
  createDatabasePools,
  streamConnectionId,
  withSystemScope,
  withWorkspaceScope,
  type DatabasePools,
} from "@threahq/backend-common"
import { MemoRepository, MessageSearchRepository } from "@threahq/memory"
import { AgentSessionRepository } from "../../src/features/agents"
import { EventService } from "../../src/features/messaging"
import { FeatureFlagService } from "../../src/features/feature-flags"
import { threaMemoryQueries } from "../../src/features/memos"
import { StreamConnectionService } from "../../src/features/stream-connections"
import { ControlPlaneClient } from "../../src/lib/control-plane-client"
import { PushService, PushSubscriptionRepository, PushTelemetry, UserSessionRepository } from "../../src/features/push"
import { ReadStateRepository, StreamEventRepository, StreamRepository } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { messageId, personaId, sessionId, stepId, streamId, workspaceId } from "../../src/lib/id"
import { addTestMember, setupIsolatedTestDatabase, testContentJson, withTransaction } from "./setup"

describe("tenant isolation under row-level security", () => {
  let admin: Pool
  let cleanup: () => Promise<void>
  let pools: DatabasePools
  const workspaceA = workspaceId()
  const workspaceB = workspaceId()
  const seeded: Record<string, { ownerId: string; streamId: string; messageId: string }> = {}

  async function seedWorkspace(ws: string) {
    const owner = await withSystemScope(() => addTestMember(pools.main, ws, `owner_${ws}`))
    await withSystemScope(() =>
      WorkspaceRepository.insert(pools.main, { id: ws, name: ws, slug: `slug-${ws}`, createdBy: owner.id })
    )
    seeded[ws] = await withWorkspaceScope(ws, async () => {
      const stream = await StreamRepository.insert(pools.main, {
        id: streamId(),
        workspaceId: ws,
        type: StreamTypes.CHANNEL,
        slug: `general-${ws.slice(-6).toLowerCase()}`,
        visibility: Visibilities.PUBLIC,
        createdBy: owner.id,
      })
      const message = await new EventService(pools.main).createMessage({
        workspaceId: ws,
        streamId: stream.id,
        authorId: owner.id,
        authorType: AuthorTypes.USER,
        contentJson: testContentJson("hello"),
        contentMarkdown: "hello",
      })
      return { ownerId: owner.id, streamId: stream.id, messageId: message.id }
    })
  }

  function rlsPools(mainMax: number): DatabasePools {
    return createDatabasePools(admin.options.connectionString!, {
      mainMax,
      realtimeMax: 1,
      listenMax: 1,
      enforceRls: true,
    })
  }

  async function endPools(target: DatabasePools): Promise<void> {
    await Promise.all([target.main, target.realtime, target.listen, target.owner].map((pool) => pool.end()))
  }

  async function workspaceTables(): Promise<string[]> {
    const result = await admin.query<{ table: string }>(`
      SELECT c.relname AS table
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      ORDER BY 1
    `)
    return result.rows.map((row) => row.table)
  }

  async function seedMessageEvents(stream: string, idStem: string, count: number, afterSequence: number) {
    await admin.query(
      `WITH filler AS (
         SELECT $4::int + g AS sequence, $2 || '_' || g AS message_id FROM generate_series(1, $3::int) g
       ), inserted AS (
         INSERT INTO messages (id, workspace_id, stream_id, sequence, author_id, author_type, content_markdown, content_json)
         SELECT message_id, $5, $1, sequence, 'filler', 'user', 'filler', '{}'::jsonb FROM filler
       )
       INSERT INTO stream_events (id, workspace_id, stream_id, sequence, event_type, payload, actor_id)
       SELECT 'evt_' || message_id, $5, $1, sequence, 'message_created', jsonb_build_object('messageId', message_id), 'filler'
       FROM filler`,
      [stream, idStem, count, afterSequence, workspaceA]
    )
    await admin.query("ANALYZE messages; ANALYZE stream_events")
  }

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("tenant_isolation")
    admin = isolated.pool
    cleanup = isolated.cleanup
    pools = rlsPools(4)
    await seedWorkspace(workspaceA)
    await seedWorkspace(workspaceB)
  }, 60_000)

  afterAll(async () => {
    await endPools(pools)
    await cleanup()
  }, 30_000)

  test("every table carrying workspace_id, and workspaces itself, has row-level security and the isolation policy", async () => {
    const result = await admin.query<{ table: string; protected: boolean }>(`
      SELECT c.relname AS table,
        coalesce(c.relrowsecurity AND p.cmd = 'ALL' AND p.qual = p.with_check AND p.qual = format(
          '(%s = current_setting(''app.workspace_id''::text, true))',
          CASE WHEN c.relname = 'workspaces' THEN 'id' ELSE 'workspace_id' END
        ), false) AS protected
      FROM pg_class c
      LEFT JOIN pg_policies p ON p.schemaname = 'public' AND p.tablename = c.relname AND p.policyname = 'workspace_isolation'
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
        AND (c.relname = 'workspaces' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped
        ))
    `)
    const others = await admin.query<{ policy: string }>(`
      SELECT tablename || '.' || policyname || ' ' || cmd || ' ' || qual AS policy
      FROM pg_policies WHERE schemaname = 'public' AND policyname <> 'workspace_isolation'
    `)
    const unprotected = result.rows.filter((row) => !row.protected).map((row) => row.table)

    expect({ tables: result.rows.length > 100, unprotected, others: others.rows.map((row) => row.policy) }).toEqual({
      tables: true,
      unprotected: [],
      others: ["personas.global_personas SELECT (workspace_id IS NULL)"],
    })
  })

  test("the app role cannot bypass or own its way out of the policies; the system role bypasses them", async () => {
    const roles = await admin.query<{ role: string; superuser: boolean; bypass: boolean; owned: number }>(`
      SELECT r.rolname AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypass,
        (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid AND c.relnamespace = 'public'::regnamespace) AS owned
      FROM pg_roles r WHERE r.rolname IN ('threa_app', 'threa_system') ORDER BY 1
    `)
    const disable = await withWorkspaceScope(workspaceA, () =>
      pools.main.query("ALTER TABLE messages DISABLE ROW LEVEL SECURITY").then(
        () => "altered",
        (error: { code?: string }) => error.code
      )
    )

    expect({ roles: roles.rows, disable }).toEqual({
      roles: [
        { role: "threa_app", superuser: false, bypass: false, owned: 0 },
        { role: "threa_system", superuser: false, bypass: true, owned: 0 },
      ],
      disable: "42501",
    })
  })

  test("a workspace-scoped connection sees none of another workspace's rows in any table, even when it asks for them", async () => {
    const leaks: Record<string, number> = {}
    const seededB: Record<string, number> = {}
    for (const table of await workspaceTables()) {
      const visible = await withWorkspaceScope(workspaceA, () =>
        pools.main.query<{ n: number }>(`SELECT count(*)::int AS n FROM "${table}" WHERE workspace_id <> $1`, [
          workspaceA,
        ])
      )
      if (visible.rows[0].n > 0) leaks[table] = visible.rows[0].n
      const owned = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "${table}" WHERE workspace_id = $1`,
        [workspaceB]
      )
      if (owned.rows[0].n > 0) seededB[table] = owned.rows[0].n
    }

    expect({
      leaks,
      seededB: Object.keys(seededB).filter((table) =>
        ["messages", "streams", "users", "stream_events"].includes(table)
      ),
    }).toEqual({ leaks: {}, seededB: ["messages", "stream_events", "streams", "users"] })
  })

  test("writes aimed at another workspace touch nothing or are refused", async () => {
    const outcome = await withWorkspaceScope(workspaceA, async () => {
      const update = await pools.main.query("UPDATE messages SET content_markdown = 'pwned' WHERE workspace_id = $1", [
        workspaceB,
      ])
      const remove = await pools.main.query("DELETE FROM streams WHERE workspace_id = $1", [workspaceB])
      const move = await pools.main
        .query("UPDATE streams SET workspace_id = $1 WHERE workspace_id = $2", [workspaceB, workspaceA])
        .then(
          () => "moved",
          (error: { code?: string }) => error.code
        )
      const workspaceRow = await pools.main.query("SELECT id FROM workspaces")
      const removedGlobalPersonas = await pools.main.query("DELETE FROM personas WHERE workspace_id IS NULL")
      const globalPersonas = await pools.main.query("SELECT id FROM personas WHERE workspace_id IS NULL")
      return {
        updated: update.rowCount,
        deleted: remove.rowCount,
        move,
        workspaces: workspaceRow.rows.map((row) => row.id),
        globalPersonas: { deleted: removedGlobalPersonas.rowCount, readable: globalPersonas.rows.length > 0 },
      }
    })

    expect(outcome).toEqual({
      updated: 0,
      deleted: 0,
      move: "42501",
      workspaces: [workspaceA],
      globalPersonas: { deleted: 0, readable: true },
    })
  })

  test("one physical connection reused across scopes carries only the current one, and a checkout with no scope is refused or, when reported, sees nothing", async () => {
    const single = rlsPools(1)
    const reporting = createDatabasePools(admin.options.connectionString!, {
      mainMax: 1,
      realtimeMax: 1,
      listenMax: 1,
      enforceRls: true,
      onMissingScope: () => {},
    })
    const workspacesIn = (pool: Pool) => async () =>
      (await pool.query<{ workspace_id: string }>("SELECT DISTINCT workspace_id FROM streams ORDER BY 1")).rows.map(
        (row) => row.workspace_id
      )
    const streams = workspacesIn(single.main)
    const a = await withWorkspaceScope(workspaceA, streams)
    const b = await withWorkspaceScope(workspaceB, streams)
    const system = await withSystemScope(streams)
    const afterSystem = await withWorkspaceScope(workspaceA, streams)
    const unscoped = await streams().then(
      () => "allowed",
      (error) => (error instanceof MissingDbScopeError ? "refused" : String(error))
    )
    await withSystemScope(workspacesIn(reporting.main))
    const reported = await workspacesIn(reporting.main)()
    await Promise.all([endPools(single), endPools(reporting)])

    expect({ a, b, system, afterSystem, unscoped, reported }).toEqual({
      a: [workspaceA],
      b: [workspaceB],
      system: [workspaceA, workspaceB].sort(),
      afterSystem: [workspaceA],
      unscoped: "refused",
      reported: [],
    })
  })

  test("every pool connection runs with JIT off, also when the caller sets its own connection options", async () => {
    const jit = async (pool: Pool) => (await pool.query<{ jit: string }>("SHOW jit")).rows[0].jit
    const withOptions = createDatabasePool(admin.options.connectionString!, {
      max: 1,
      options: "-c statement_timeout=30000",
    })

    try {
      expect({
        workspace: await withWorkspaceScope(workspaceA, () => jit(pools.main)),
        system: await withSystemScope(() => jit(pools.realtime)),
        listen: await jit(pools.listen),
        owner: await jit(pools.owner),
        withOptions: await jit(withOptions),
        callerOption: (await withOptions.query<{ statement_timeout: string }>("SHOW statement_timeout")).rows[0]
          .statement_timeout,
      }).toEqual({
        workspace: "off",
        system: "off",
        listen: "off",
        owner: "off",
        withOptions: "off",
        callerOption: "30s",
      })
    } finally {
      await withOptions.end()
    }
  })

  test("message search finds through the full-text index under row-level security, and only in its own workspace", async () => {
    for (const ws of [workspaceA, workspaceB]) {
      await admin.query(
        `INSERT INTO messages (id, workspace_id, stream_id, sequence, author_id, author_type, content_markdown, content_json)
         SELECT $1 || '_filler_' || g, $2, $3, 1000 + g, 'filler', 'user', 'filler chatter ' || g, '{}'::jsonb
         FROM generate_series(1, 3000) g`,
        [seeded[ws].messageId, ws, seeded[ws].streamId]
      )
    }
    await admin.query("ANALYZE messages")

    const search = await withWorkspaceScope(workspaceA, () =>
      withTransaction(pools.main, async (client) => {
        const results = await MessageSearchRepository.fullTextSearch(client, {
          workspaceId: workspaceA,
          query: "hello",
          streamIds: [seeded[workspaceA].streamId, seeded[workspaceB].streamId],
          filters: {},
          limit: 10,
        })
        const scans = await client.query<{ n: number }>(
          "SELECT pg_stat_get_xact_numscans('idx_messages_search'::regclass)::int AS n"
        )
        const direct = await client.query(
          "SELECT messages_matching_search($1, plainto_tsquery('simple', 'hello')) AS id",
          [workspaceB]
        )
        return { found: results.map((result) => result.id), indexScans: scans.rows[0]?.n ?? 0, direct: direct.rows }
      })
    )

    const unbound = await withTransaction(admin, async (client) => {
      await client.query("SET LOCAL ROLE threa_app")
      const direct = await client.query(
        "SELECT messages_matching_search($1, plainto_tsquery('simple', 'hello')) AS id",
        [workspaceB]
      )
      return direct.rows
    })

    expect({ found: search.found, usedIndex: search.indexScans > 0, direct: search.direct, unbound }).toEqual({
      found: [seeded[workspaceA].messageId],
      usedIndex: true,
      direct: [],
      unbound: [],
    })
  })

  test("inbox arrivals and message-event lookups reach their rows through an index under row-level security", async () => {
    const { streamId: stream, messageId: seedMessage } = seeded[workspaceA]
    await seedMessageEvents(stream, `${seedMessage}_arrival`, 3000, 5000)

    const lookups = await withWorkspaceScope(workspaceA, () =>
      withTransaction(pools.main, async (client) => {
        const arrivals = await ReadStateRepository.listInboxArrivals(client, workspaceA, "usr_reader", [stream])
        const event = await StreamEventRepository.findByMessageId(
          client,
          workspaceA,
          stream,
          `${seedMessage}_arrival_3000`
        )
        const scans = await client.query<{ messages: number; messages_pkey: number; event_message_index: number }>(`
          SELECT pg_stat_get_xact_numscans('messages'::regclass)::int AS messages,
            pg_stat_get_xact_numscans('messages_pkey'::regclass)::int AS messages_pkey,
            pg_stat_get_xact_numscans('idx_stream_events_ws_message_id'::regclass)::int AS event_message_index
        `)
        return { arrived: Object.keys(arrivals), event: event?.id, ...scans.rows[0] }
      })
    )

    expect({
      arrived: lookups.arrived,
      event: lookups.event,
      scannedAllMessages: lookups.messages > 0,
      messageByPrimaryKey: lookups.messages_pkey > 0,
      eventByMessageIndex: lookups.event_message_index > 0,
    }).toEqual({
      arrived: [stream],
      event: `evt_${seedMessage}_arrival_3000`,
      scannedAllMessages: false,
      messageByPrimaryKey: true,
      eventByMessageIndex: true,
    })
  })

  test("unread counts, inbox arrivals and mark-as-read skip the events below the read position under row-level security", async () => {
    const events = 3000
    const readEvents = events - 10
    const reader = "usr_reader"
    const stream = streamId()
    const eventAt = (position: number) => `evt_${stream}_${position}`
    await withWorkspaceScope(workspaceA, async () => {
      await StreamRepository.insert(pools.main, {
        id: stream,
        workspaceId: workspaceA,
        type: StreamTypes.CHANNEL,
        slug: `long-${stream.slice(-6).toLowerCase()}`,
        visibility: Visibilities.PUBLIC,
        createdBy: seeded[workspaceA].ownerId,
      })
    })
    await seedMessageEvents(stream, stream, events, 0)
    await withWorkspaceScope(workspaceA, () =>
      ReadStateRepository.set(pools.main, workspaceA, stream, reader, eventAt(readEvents))
    )

    const countingEventsRead = <T>(run: (client: PoolClient) => Promise<T>) =>
      withWorkspaceScope(workspaceA, () =>
        withTransaction(pools.main, async (client) => {
          const result = await run(client)
          const read = await client.query<{ n: number }>(`
            SELECT (pg_stat_get_xact_tuples_returned('stream_events'::regclass)
              + COALESCE(SUM(pg_stat_get_xact_tuples_returned(indexrelid)), 0))::int AS n
            FROM pg_index WHERE indrelid = 'stream_events'::regclass
          `)
          return { result, skippedReadEvents: read.rows[0].n > 0 && read.rows[0].n < readEvents }
        })
      )

    const unread = await countingEventsRead(async (client) => {
      const counts = await StreamEventRepository.countUnreadByStreamBatch(client, workspaceA, [
        { streamId: stream, memberId: reader, lastReadEventId: eventAt(readEvents) },
      ])
      return counts.get(stream)?.unreadCount
    })
    const arrivals = await countingEventsRead(async (client) =>
      Object.keys(await ReadStateRepository.listInboxArrivals(client, workspaceA, reader, [stream]))
    )
    const advanced = await countingEventsRead(async (client) => {
      const { held } = await ReadStateRepository.advance(client, workspaceA, stream, reader, eventAt(events), {
        holdInInbox: true,
      })
      return held
    })

    expect({ unread, arrivals, advanced }).toEqual({
      unread: { result: 10, skippedReadEvents: true },
      arrivals: { result: [stream], skippedReadEvents: true },
      advanced: { result: true, skippedReadEvents: true },
    })
  })

  test("the per-stream memo list reaches each memo's root stream through an index", async () => {
    const memos = 40
    const stream = streamId()
    await admin.query(
      `INSERT INTO streams (id, workspace_id, type, visibility, created_by)
       SELECT 'filler_' || $1 || '_' || g, $2, 'channel', 'public', $3 FROM generate_series(1, 1000) g`,
      [stream, workspaceA, seeded[workspaceA].ownerId]
    )
    await withWorkspaceScope(workspaceA, async () => {
      await StreamRepository.insert(pools.main, {
        id: stream,
        workspaceId: workspaceA,
        type: StreamTypes.CHANNEL,
        slug: `memos-${stream.slice(-6).toLowerCase()}`,
        visibility: Visibilities.PUBLIC,
        createdBy: seeded[workspaceA].ownerId,
      })
    })
    await seedMessageEvents(stream, stream, memos, 0)
    await admin.query(
      `INSERT INTO memos (id, workspace_id, memo_type, source_message_id, title, abstract,
                          source_message_ids, participant_ids, knowledge_type, source_stream_ids)
       SELECT 'memo_' || $1 || '_' || g, $2, 'message', $1 || '_' || g, 'memo', 'abstract',
              ARRAY[$1 || '_' || g], ARRAY[$3], 'decision', ARRAY[$1]
       FROM generate_series(1, $4::int) g`,
      [stream, workspaceA, seeded[workspaceA].ownerId, memos]
    )
    await admin.query("ANALYZE streams; ANALYZE memos")

    const listed = await withWorkspaceScope(workspaceA, () =>
      withTransaction(pools.main, async (client) => {
        await client.query(
          "SET LOCAL enable_hashjoin = off; SET LOCAL enable_mergejoin = off; SET LOCAL enable_material = off; SET LOCAL enable_memoize = off"
        )
        const found = await MemoRepository.findByStream(client, threaMemoryQueries, workspaceA, stream, {
          scopeUserId: null,
          audiences: [{ kind: "room", roomStreamId: stream }],
          limit: memos,
        })
        const read = await client.query<{ n: number }>(`
          SELECT (pg_stat_get_xact_tuples_returned('streams'::regclass)
            + COALESCE(SUM(pg_stat_get_xact_tuples_returned(indexrelid)), 0))::int AS n
          FROM pg_index WHERE indrelid = 'streams'::regclass
        `)
        return { found: found.length, rootsReachedThroughIndex: read.rows[0].n > 0 && read.rows[0].n < memos * 10 }
      })
    )

    expect(listed).toEqual({ found: memos, rootsReachedThroughIndex: true })
  })

  test("message search reads its semantic candidates through the embedding index under row-level security: nearest first, as many as it ranks, only in its own workspace, and ranked exactly when the index scan comes up short", async () => {
    const queryEmbedding = Array.from({ length: 1536 }, (_, dimension) => (dimension % 7) + 1)
    const limit = 100
    const indexCandidates = 400
    const farStream = streamId()
    await withWorkspaceScope(workspaceA, async () => {
      await StreamRepository.insert(pools.main, {
        id: farStream,
        workspaceId: workspaceA,
        type: StreamTypes.CHANNEL,
        slug: `far-${farStream.slice(-6).toLowerCase()}`,
        visibility: Visibilities.PUBLIC,
        createdBy: seeded[workspaceA].ownerId,
      })
    })
    const seedEmbedded = (ws: string, stream: string, idStem: string, count: number, direction: 1 | -1) =>
      admin.query(
        `INSERT INTO messages (id, workspace_id, stream_id, sequence, author_id, author_type, content_markdown, content_json, embedding)
         SELECT $1 || '_' || g, $2, $3, 50000 + g, 'filler', 'user', 'embedded', '{}'::jsonb,
                (SELECT array_agg($5::int * (((d - 1) % 7) + 1 + CASE WHEN g = 1 THEN 0 ELSE random() END) ORDER BY d)::vector
                 FROM generate_series(1, 1536) d)
         FROM generate_series(1, $4::int) g`,
        [idStem, ws, stream, count, direction]
      )
    const near = (ws: string) => `${seeded[ws].messageId}_near`
    await seedEmbedded(workspaceA, seeded[workspaceA].streamId, near(workspaceA), indexCandidates + 50, 1)
    await seedEmbedded(workspaceB, seeded[workspaceB].streamId, near(workspaceB), indexCandidates + 50, 1)
    await seedEmbedded(workspaceA, farStream, `${farStream}_far`, 150, -1)
    await admin.query("ANALYZE messages")

    const search = (streamIds: string[], scanBudget: string) =>
      withWorkspaceScope(workspaceA, () =>
        withTransaction(pools.main, async (client) => {
          await client.query(`SET LOCAL enable_sort = off; ${scanBudget}`)
          const results = await MessageSearchRepository.hybridSearch(client, {
            workspaceId: workspaceA,
            query: "matchesnomessage",
            embedding: queryEmbedding,
            streamIds,
            filters: {},
            limit,
            keywordWeight: 0.4,
            semanticWeight: 0.6,
          })
          const read = await client.query<{ n: number }>(
            "SELECT pg_stat_get_xact_tuples_returned('idx_messages_embedding_approx'::regclass)::int AS n"
          )
          return { found: results.map((result) => result.id), readFromIndex: read.rows[0]?.n ?? 0 }
        })
      )

    const served = await search([seeded[workspaceA].streamId, seeded[workspaceB].streamId], "")
    const fellShort = await search([farStream], "SET LOCAL hnsw.max_scan_tuples = 1")

    expect({
      nearest: served.found[0],
      found: served.found.length,
      foreign: served.found.filter((id) => !id.startsWith(near(workspaceA))),
      indexSuppliedTheCandidates: served.readFromIndex >= indexCandidates,
      foundWhenIndexFellShort: fellShort.found.filter((id) => id.startsWith(`${farStream}_far`)).length,
    }).toEqual({
      nearest: `${near(workspaceA)}_1`,
      found: limit,
      foreign: [],
      indexSuppliedTheCandidates: true,
      foundWhenIndexFellShort: limit,
    })
  })

  test("a browser active in another workspace keeps its push subscription in this one alive", async () => {
    const send = spyOn(webpush, "sendNotification").mockResolvedValue({} as never)
    const deviceKey = `device_${workspaceA}`
    const service = new PushService({
      pool: pools.main,
      telemetry: new PushTelemetry({ reporter: new DisabledAnalyticsReporter() }),
      vapidConfig: {
        publicKey: "BM1RQ2UEVpAlbEgYOQ3bDrGAOrJGBmmh4_4UkmtGRzhi-5WPFmPuJbA6zv4kCp0iycvTaH6eveCXedCE0xSnZbk",
        privateKey: "eHUfakWGHrS4ft0HiSGyhTOBCQJ9VAKWl4XK53qsjMg",
        subject: "mailto:test@threa.app",
      },
      lookups: {} as ConstructorParameters<typeof PushService>[0]["lookups"],
    })
    const subscription = await withWorkspaceScope(workspaceA, () =>
      PushSubscriptionRepository.insert(pools.main, {
        workspaceId: workspaceA,
        userId: seeded[workspaceA].ownerId,
        endpoint: "https://push.example.com/sub/tenant-isolation",
        p256dh: webpush.generateVAPIDKeys().publicKey,
        auth: randomBytes(16).toString("base64url"),
        deviceKey,
      })
    )
    await admin.query("UPDATE push_subscriptions SET updated_at = now() - interval '60 days' WHERE id = $1", [
      subscription.id,
    ])
    await withWorkspaceScope(workspaceB, () =>
      UserSessionRepository.upsert(pools.main, {
        workspaceId: workspaceB,
        userId: seeded[workspaceB].ownerId,
        deviceKey,
      })
    )

    await withWorkspaceScope(workspaceA, () =>
      service.deliverSessionExpired({
        workspaceId: workspaceA,
        subscriptionId: subscription.id,
        generation: subscription.generation,
      })
    )
    const kept = await admin.query("SELECT 1 FROM push_subscriptions WHERE id = $1", [subscription.id])
    const sent = send.mock.calls.filter(([target]) => target.endpoint === subscription.endpoint).length
    send.mockRestore()

    expect({ sent, kept: kept.rowCount }).toEqual({ sent: 0, kept: 1 })
  })

  test("appending a step under an id another workspace already holds is refused instead of retrying forever", async () => {
    const takenId = stepId()
    const sessions: Record<string, string> = {}
    for (const ws of [workspaceA, workspaceB]) {
      sessions[ws] = sessionId()
      await withWorkspaceScope(ws, () =>
        AgentSessionRepository.insert(pools.main, {
          id: sessions[ws],
          workspaceId: ws,
          streamId: seeded[ws].streamId,
          personaId: personaId(),
          triggerMessageId: messageId(),
          status: AgentSessionStatuses.RUNNING,
        })
      )
    }
    const append = (ws: string) =>
      withWorkspaceScope(ws, () =>
        AgentSessionRepository.appendStep(pools.main, ws, {
          id: takenId,
          sessionId: sessions[ws],
          stepType: AgentStepTypes.THINKING,
          startedAt: new Date(),
        })
      )
    await append(workspaceB)

    const outcome = await append(workspaceA).then(
      () => "appended",
      (error: Error) => error.message
    )

    expect(outcome).toBe(`agent_session_steps could not append step id ${takenId}`)
  })

  test("accepting a shared channel from inside one workspace writes the connection on both sides in the region", async () => {
    const service = new StreamConnectionService({
      pool: pools.main,
      controlPlaneClient: new ControlPlaneClient("http://127.0.0.1:9", "unused"),
      featureFlagService: new FeatureFlagService(pools.main),
    })
    const connectionId = streamConnectionId()

    await withWorkspaceScope(workspaceB, () =>
      service.applySnapshot({
        id: connectionId,
        revision: 2,
        state: "active",
        hostWorkspaceId: workspaceA,
        hostWorkspaceName: "Acme",
        hostRegion: "eu",
        hostStreamId: seeded[workspaceA].streamId,
        invitedBy: seeded[workspaceA].ownerId,
        partnerWorkspaceId: workspaceB,
        partnerWorkspaceName: "Globex",
        partnerRegion: "eu",
        partnerVisibility: "private",
        acceptedBy: seeded[workspaceB].ownerId,
        peerWorkspaceIds: [],
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        hostWorkspaceIconKey: null,
        partnerWorkspaceIconKey: null,
      })
    )
    const sides = await admin.query<{ workspace_id: string }>(
      "SELECT workspace_id FROM stream_connections WHERE id = $1 ORDER BY 1",
      [connectionId]
    )

    expect(sides.rows.map((row) => row.workspace_id)).toEqual([workspaceA, workspaceB].sort())
  })
})
