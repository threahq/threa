import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import type { IngestOp } from "@threahq/types"
import { ChannelMirror } from "../../src/mirror/channels"
import { InstallationMirror } from "../../src/mirror/installation"
import { CHANNEL_REMOVAL_DELAY_MS, ChannelRemovals } from "../../src/mirror/removals"
import { UserMirror } from "../../src/mirror/users"
import { bridgeClockVersion } from "../../src/normalize/ops"
import { IngestPlanner } from "../../src/normalize/plan"
import { ChannelAllowlist } from "../../src/slack/allowlist"
import { SlackClient } from "../../src/slack/client"
import { MethodLimiter } from "../../src/slack/limiter"
import { PlanDelivery } from "../../src/target/deliver"
import { MemoryIngestClient } from "../../src/target/memory-ingest-client"
import type { IngestTarget } from "../../src/target/target"
import { createBridgeTestDatabase, SYNTHETIC_TENANT_ID } from "../app"
import { FAKE_INTEGRATION_KEY, startFakeIngest, type FakeIngest } from "../support/fake-ingest"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"

const GENERAL = "C0SYNTH01"
const OPS = "C0SYNTH02"
const OLD_DM = "D0SYNTH09"
const T0 = new Date("2026-12-07T09:00:00.000Z")
const later = (ms: number) => new Date(T0.getTime() + ms)
const HOUR_MS = 60 * 60 * 1000

describe("conversations taken off the allowlist", () => {
  let db: TestDatabase
  let fakeSlack: FakeSlack
  let fakeIngest: FakeIngest
  let delivery: PlanDelivery
  /** Runs before each batch reaches the fake ingest. */
  let beforeBatch: ((ops: IngestOp[]) => Promise<void>) | null = null
  const removals = (listed: string[]) =>
    new ChannelRemovals({
      pool: db.pool,
      tenantId: SYNTHETIC_TENANT_ID,
      channelAllowlist: new ChannelAllowlist(new Set(listed)),
      delivery,
    })

  beforeAll(async () => {
    db = await createBridgeTestDatabase("removals")
    fakeSlack = startFakeSlack()
    fakeIngest = startFakeIngest()
    const client = new MemoryIngestClient({ baseUrl: fakeIngest.baseUrl, integrationKey: FAKE_INTEGRATION_KEY })
    const target: IngestTarget = {
      deliver: async (ops) => {
        await beforeBatch?.(ops)
        return client.deliver(ops)
      },
      vouch: (request) => client.vouch(request),
      listOffContainers: () => client.listOffContainers(),
    }
    const deps = {
      pool: db.pool,
      slack: new SlackClient({ baseUrl: fakeSlack.baseUrl, limiter: new MethodLimiter() }),
      tenantId: SYNTHETIC_TENANT_ID,
    }
    const users = new UserMirror(deps)
    const channels = new ChannelMirror(deps)
    const planner = new IngestPlanner({
      users,
      channels,
      installation: new InstallationMirror(deps),
      channelAllowlist: new ChannelAllowlist(null),
    })
    delivery = new PlanDelivery({ pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, target, planner, users, channels })
  })

  afterAll(async () => {
    await fakeIngest?.stop()
    await fakeSlack?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    await db.pool.query(sql`
      TRUNCATE slack_channels, slack_conversation_cursors, slack_thread_cursors, slack_events, slack_channel_removals
    `)
    for (const [channelId, kind] of [
      [GENERAL, "channel"],
      [OPS, "channel"],
      [OLD_DM, "dm"],
    ]) {
      await db.pool.query(sql`
        INSERT INTO slack_channels (tenant_id, channel_id, kind, is_private, is_ext_shared, name, synced_at)
        VALUES (${SYNTHETIC_TENANT_ID}, ${channelId}, ${kind}, false, false, ${channelId}, NOW())
      `)
      await db.pool.query(sql`
        INSERT INTO slack_conversation_cursors (tenant_id, channel_id, history_ts)
        VALUES (${SYNTHETIC_TENANT_ID}, ${channelId}, '1765000000.000100')
      `)
      await db.pool.query(sql`
        INSERT INTO slack_thread_cursors (tenant_id, channel_id, thread_ts, latest_reply_ts)
        VALUES (${SYNTHETIC_TENANT_ID}, ${channelId}, '1765000000.000100', '1765000000.000200')
      `)
    }
    const events: Array<[string, string, Record<string, unknown>]> = [
      ["evt_ops_received", "received", { event: { type: "message", channel: OPS, text: "Synthetic ops note" } }],
      ["evt_ops_dead", "dead", { event: { type: "reaction_added", item: { channel: OPS } } }],
      ["evt_ops_renamed", "received", { event: { type: "channel_rename", channel: { id: OPS, name: "ops-2" } } }],
      ["evt_general", "dead", { event: { type: "message", channel: GENERAL, text: "Synthetic general note" } }],
      ["evt_settled", "delivered", {}],
    ]
    for (const [id, status, payload] of events) {
      await db.pool.query(sql`
        INSERT INTO slack_events (id, tenant_id, event_id, event_type, payload, status)
        VALUES (${id}, ${SYNTHETIC_TENANT_ID}, ${id}, 'event_callback', ${JSON.stringify(payload)}, ${status})
      `)
    }
    fakeIngest.reset()
    beforeBatch = null
  })

  async function marks() {
    const result = await db.pool.query<{ channel_id: string; purge_after: Date }>(sql`
      SELECT channel_id, purge_after FROM slack_channel_removals WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
      ORDER BY channel_id
    `)
    return result.rows.map((row) => ({ channelId: row.channel_id, purgeAfter: row.purge_after.toISOString() }))
  }

  /** What the bridge still holds per table, as conversation ids, or event ids for events. */
  async function held() {
    const ids = async (table: string) =>
      (
        await db.pool.query<{ channel_id: string }>({
          text: `SELECT DISTINCT channel_id FROM ${table} WHERE tenant_id = $1 ORDER BY channel_id`,
          values: [SYNTHETIC_TENANT_ID],
        })
      ).rows.map((row) => row.channel_id)
    const events = await db.pool.query<{ id: string }>(sql`
      SELECT id FROM slack_events WHERE tenant_id = ${SYNTHETIC_TENANT_ID} ORDER BY id
    `)
    return {
      channels: await ids("slack_channels"),
      cursors: await ids("slack_conversation_cursors"),
      threadCursors: await ids("slack_thread_cursors"),
      events: events.rows.map((row) => row.id),
    }
  }

  const everything = {
    channels: [GENERAL, OPS, OLD_DM],
    cursors: [GENERAL, OPS, OLD_DM],
    threadCursors: [GENERAL, OPS, OLD_DM],
    events: ["evt_general", "evt_ops_dead", "evt_ops_received", "evt_ops_renamed", "evt_settled"],
  }
  const hidden = (externalId: string, at: Date, isHidden = true): IngestOp => ({
    op: "container.hidden.set",
    externalId,
    hidden: isHidden,
    version: bridgeClockVersion(at),
  })

  test("a mirrored conversation off the list is marked and hidden; a later pass hides it again and keeps the due time", async () => {
    const dueAt = later(CHANNEL_REMOVAL_DELAY_MS).toISOString()
    await removals([GENERAL]).run(T0)
    const first = { batches: [...fakeIngest.batches], marks: await marks() }
    fakeIngest.reset()
    await removals([GENERAL]).run(later(HOUR_MS))

    expect({ first, second: { batches: fakeIngest.batches, marks: await marks() }, held: await held() }).toEqual({
      first: {
        batches: [[hidden(OPS, T0), hidden(OLD_DM, T0)]],
        marks: [
          { channelId: OPS, purgeAfter: dueAt },
          { channelId: OLD_DM, purgeAfter: dueAt },
        ],
      },
      second: {
        batches: [[hidden(OPS, later(HOUR_MS)), hidden(OLD_DM, later(HOUR_MS))]],
        marks: [
          { channelId: OPS, purgeAfter: dueAt },
          { channelId: OLD_DM, purgeAfter: dueAt },
        ],
      },
      held: everything,
    })
  })

  test("a conversation put back on the list before the due time is shown again and loses its mark, and nothing is deleted", async () => {
    await removals([GENERAL]).run(T0)
    fakeIngest.reset()
    await removals([GENERAL, OPS]).run(later(2 * HOUR_MS))

    expect({ batches: fakeIngest.batches, marks: await marks(), held: await held() }).toEqual({
      batches: [[hidden(OLD_DM, later(2 * HOUR_MS)), hidden(OPS, later(2 * HOUR_MS), false)]],
      marks: [{ channelId: OLD_DM, purgeAfter: later(CHANNEL_REMOVAL_DELAY_MS).toISOString() }],
      held: everything,
    })
  })

  test("a show memory answers stale keeps the mark, and the next pass sends it again", async () => {
    await removals([GENERAL]).run(T0)
    fakeIngest.reset()
    fakeIngest.stale((op) => op.op === "container.hidden.set" && !op.hidden, 1)
    await removals([GENERAL, OPS]).run(later(HOUR_MS))
    const afterStale = await marks()
    fakeIngest.reset()
    await removals([GENERAL, OPS]).run(later(2 * HOUR_MS))

    expect({ afterStale, batches: fakeIngest.batches, marks: await marks() }).toEqual({
      afterStale: [
        { channelId: OPS, purgeAfter: later(CHANNEL_REMOVAL_DELAY_MS).toISOString() },
        { channelId: OLD_DM, purgeAfter: later(CHANNEL_REMOVAL_DELAY_MS).toISOString() },
      ],
      batches: [[hidden(OLD_DM, later(2 * HOUR_MS)), hidden(OPS, later(2 * HOUR_MS), false)]],
      marks: [{ channelId: OLD_DM, purgeAfter: later(CHANNEL_REMOVAL_DELAY_MS).toISOString() }],
    })
  })

  test("a due mark sends the purge, and only once memory applied it are the bridge's rows for the conversation deleted", async () => {
    await removals([GENERAL, OLD_DM]).run(T0)
    fakeIngest.reset()
    const heldWhilePurging: Array<Awaited<ReturnType<typeof held>>> = []
    beforeBatch = async () => {
      heldWhilePurging.push(await held())
    }
    const due = later(CHANNEL_REMOVAL_DELAY_MS)
    await removals([GENERAL, OLD_DM]).run(due)

    expect({
      batches: fakeIngest.batches,
      heldWhilePurging,
      marks: await marks(),
      held: await held(),
    }).toEqual({
      batches: [[hidden(OPS, due), { op: "container.purge", externalId: OPS }]],
      heldWhilePurging: [everything],
      marks: [],
      held: {
        channels: [GENERAL, OLD_DM],
        cursors: [GENERAL, OLD_DM],
        threadCursors: [GENERAL, OLD_DM],
        events: ["evt_general", "evt_settled"],
      },
    })
  })

  test("a conversation re-listed after memory purged it but before the bridge deleted its rows loses those rows, cursors included", async () => {
    await removals([GENERAL, OLD_DM]).run(T0)
    fakeIngest.reset()
    fakeIngest.forget([OPS])
    const relistedAt = later(CHANNEL_REMOVAL_DELAY_MS + HOUR_MS)
    await removals([GENERAL, OPS, OLD_DM]).run(relistedAt)

    expect({ batches: fakeIngest.batches, marks: await marks(), held: await held() }).toEqual({
      batches: [[hidden(OPS, relistedAt, false)]],
      marks: [],
      held: {
        channels: [GENERAL, OLD_DM],
        cursors: [GENERAL, OLD_DM],
        threadCursors: [GENERAL, OLD_DM],
        events: ["evt_general", "evt_settled"],
      },
    })
  })

  test("memory failing or refusing the purge leaves the rows and the mark; the next pass purges", async () => {
    await removals([GENERAL, OLD_DM]).run(T0)
    const due = later(CHANNEL_REMOVAL_DELAY_MS)
    const markedBefore = await marks()

    fakeIngest.answerNext(503)
    await removals([GENERAL, OLD_DM]).run(due)
    const afterFailure = { marks: await marks(), held: await held() }

    fakeIngest.reject((op) => op.op === "container.purge", "unknown_container", 1)
    await removals([GENERAL, OLD_DM]).run(later(CHANNEL_REMOVAL_DELAY_MS + HOUR_MS))
    const afterRefusal = { marks: await marks(), held: await held() }

    await removals([GENERAL, OLD_DM]).run(later(CHANNEL_REMOVAL_DELAY_MS + 2 * HOUR_MS))

    expect({ afterFailure, afterRefusal, marks: await marks(), channels: (await held()).channels }).toEqual({
      afterFailure: { marks: markedBefore, held: everything },
      afterRefusal: { marks: markedBefore, held: everything },
      marks: [],
      channels: [GENERAL, OLD_DM],
    })
  })
})
