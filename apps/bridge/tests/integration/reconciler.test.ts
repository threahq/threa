import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import type { IngestOp } from "@threahq/types"
import { ChannelMirror } from "../../src/mirror/channels"
import { InstallationMirror } from "../../src/mirror/installation"
import { ChannelRemovals } from "../../src/mirror/removals"
import { UserMirror } from "../../src/mirror/users"
import { IngestPlanner } from "../../src/normalize/plan"
import { Reconciler } from "../../src/reconcile/reconciler"
import { ChannelAllowlist } from "../../src/slack/allowlist"
import { SlackClient } from "../../src/slack/client"
import { MethodLimiter, SLACK_METHOD_SPACING_MS } from "../../src/slack/limiter"
import type { SlackMethod } from "../../src/slack/types"
import { PlanDelivery } from "../../src/target/deliver"
import { MemoryIngestClient } from "../../src/target/memory-ingest-client"
import type { IngestTarget } from "../../src/target/target"
import { createBridgeTestDatabase, SYNTHETIC_SLACK, SYNTHETIC_TENANT_ID } from "../app"
import { FAKE_INTEGRATION_KEY, startFakeIngest, type FakeIngest } from "../support/fake-ingest"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import {
  installSyntheticTokens,
  routeSyntheticWorkspace,
  syntheticChannels,
  syntheticMessage,
  tsAgo,
  type SyntheticMessage,
  type SyntheticWorkspace,
} from "../support/synthetic-workspace"

const zeroSpacing = Object.fromEntries(Object.keys(SLACK_METHOD_SPACING_MS).map((method) => [method, 0])) as Record<
  SlackMethod,
  number
>

const HOUR = 3600
const DAY = 24 * HOUR
const GENERAL = "C0SYNTH01"
const OPS = "C0SYNTH02"

interface CursorRow {
  history_ts: string | null
  backfill_done: boolean
  version: number
}

describe("Slack reconciler", () => {
  let db: TestDatabase
  let fakeSlack: FakeSlack
  let fakeIngest: FakeIngest
  let workspace: SyntheticWorkspace
  let reconciler: Reconciler
  /** A planner and reconciler over the shared database and fakes, reading only what `channelAllowlist` allows. */
  let compose: (channelAllowlist: ChannelAllowlist) => { planner: IngestPlanner; reconciler: Reconciler }
  /** Runs before each batch reaches the fake ingest; a test sets it to fail or race a batch. */
  let beforeBatch: ((ops: IngestOp[]) => Promise<void>) | null = null

  // One channel's history: a message older than the backfill reaches, a thread whose parent is older than a day and
  // whose last reply is not, and two recent messages.
  let m1: SyntheticMessage
  let m2: SyntheticMessage
  let m3: SyntheticMessage
  let r1: SyntheticMessage
  let r2: SyntheticMessage
  let m4: SyntheticMessage
  let m5: SyntheticMessage

  beforeAll(async () => {
    db = await createBridgeTestDatabase("reconciler")
    fakeSlack = startFakeSlack()
    fakeIngest = startFakeIngest()
    const slack = new SlackClient({
      baseUrl: fakeSlack.baseUrl,
      limiter: new MethodLimiter({ spacingMs: zeroSpacing }),
    })
    const client = new MemoryIngestClient({ baseUrl: fakeIngest.baseUrl, integrationKey: FAKE_INTEGRATION_KEY })
    const target: IngestTarget = {
      deliver: async (ops) => {
        await beforeBatch?.(ops)
        return client.deliver(ops)
      },
      vouch: (request) => client.vouch(request),
      listOffContainers: () => client.listOffContainers(),
    }
    const deps = { pool: db.pool, slack, tenantId: SYNTHETIC_TENANT_ID }
    compose = (channelAllowlist) => {
      const users = new UserMirror(deps)
      const channels = new ChannelMirror(deps)
      const planner = new IngestPlanner({
        users,
        channels,
        installation: new InstallationMirror(deps),
        channelAllowlist,
      })
      const delivery = new PlanDelivery({
        pool: db.pool,
        tenantId: SYNTHETIC_TENANT_ID,
        target,
        planner,
        users,
        channels,
      })
      return {
        planner,
        reconciler: new Reconciler({
          pool: db.pool,
          tenantId: SYNTHETIC_TENANT_ID,
          tokenSecret: SYNTHETIC_SLACK.tokenSecret,
          slack,
          planner,
          delivery,
          users,
          channels,
          target,
          channelAllowlist,
          removals: new ChannelRemovals({ pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, channelAllowlist, delivery }),
        }),
      }
    }
    reconciler = compose(new ChannelAllowlist(null)).reconciler
  })

  afterAll(async () => {
    await fakeIngest?.stop()
    await fakeSlack?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    await db.pool.query(sql`
      TRUNCATE slack_users, slack_channels, slack_installation, slack_user_tokens, slack_conversation_cursors,
        slack_thread_cursors, slack_channel_removals
    `)
    await installSyntheticTokens(db.pool, ["U0SYNTHA1"])
    workspace = routeSyntheticWorkspace(fakeSlack)
    for (const channelId of [...workspace.channels.keys()]) {
      if (channelId !== GENERAL) workspace.channels.delete(channelId)
    }
    workspace.pageSize = 2

    m1 = syntheticMessage(tsAgo(40 * DAY, 100), "U0SYNTHA1", "Older than the backfill reaches")
    r1 = syntheticMessage(tsAgo(2 * DAY, 310), "U0SYNTHA2", "First reply")
    r2 = syntheticMessage(tsAgo(2 * HOUR, 320), "U0SYNTHA1", "Second reply")
    const parentTs = tsAgo(3 * DAY, 300)
    r1.thread_ts = parentTs
    r2.thread_ts = parentTs
    m3 = syntheticMessage(parentTs, "U0SYNTHA1", "A thread parent", {
      thread_ts: parentTs,
      reply_count: 2,
      latest_reply: r2.ts,
    })
    m2 = syntheticMessage(tsAgo(5 * DAY, 200), "U0SYNTHA2", "Five days back")
    m4 = syntheticMessage(tsAgo(2 * HOUR, 400), "U0SYNTHA2", "Two hours back")
    m5 = syntheticMessage(tsAgo(30 * 60, 500), "U0SYNTHA1", "Half an hour back")
    workspace.history.set(GENERAL, [m1, m2, m3, m4, m5])
    workspace.replies.set(`${GENERAL}:${parentTs}`, [r1, r2])

    fakeSlack.calls.length = 0
    fakeIngest.reset()
    beforeBatch = null
  })

  const id = (message: SyntheticMessage) => `${GENERAL}:${message.ts}`
  const sentMessageIds = (batches = fakeIngest.batches) =>
    batches.flat().flatMap((op) => (op.op === "message.upsert" ? [op.externalId] : []))

  async function cursor(): Promise<CursorRow | undefined> {
    const result = await db.pool.query<CursorRow>(sql`
      SELECT history_ts, backfill_done_at IS NOT NULL AS backfill_done, version
      FROM slack_conversation_cursors WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = ${GENERAL}
    `)
    return result.rows[0]
  }

  async function threadCursor(threadTs: string): Promise<string | undefined> {
    const result = await db.pool.query<{ latest_reply_ts: string }>(sql`
      SELECT latest_reply_ts FROM slack_thread_cursors
      WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = ${GENERAL} AND thread_ts = ${threadTs}
    `)
    return result.rows[0]?.latest_reply_ts
  }

  test("1. backfill sends the installer first, then 30 days of history oldest page first and every thread", async () => {
    await reconciler.backfill("U0SYNTHA1")

    const methods = fakeSlack.calls.map((call) => call.method)
    expect({
      first: fakeIngest.batches[0],
      directory: {
        listings: fakeSlack.callsOf("users.list").filter((call) => !call.params.cursor).length,
        listedBeforeHistory: methods.lastIndexOf("users.list") < methods.indexOf("conversations.history"),
      },
      messages: sentMessageIds(),
      cursor: await cursor(),
      thread: await threadCursor(m3.ts),
    }).toEqual({
      first: [expect.objectContaining({ op: "author.upsert", externalId: "U0SYNTHA1" })],
      directory: { listings: 1, listedBeforeHistory: true },
      messages: [id(m2), id(m3), id(r1), id(r2), id(m4), id(m5)],
      cursor: { history_ts: m5.ts, backfill_done: true, version: 2 },
      thread: r2.ts,
    })
  })

  test("2. a later pass sends only what is new or edited, and never a delete for a message gone from history", async () => {
    await reconciler.backfill("U0SYNTHA1")
    fakeIngest.reset()

    await reconciler.reconcile()
    const quiet = sentMessageIds()

    const m6 = syntheticMessage(tsAgo(60, 600), "U0SYNTHA2", "Arrived while an event was lost")
    m4.edited = { user: "U0SYNTHA2", ts: tsAgo(90) }
    m4.text = "Two hours back, edited"
    workspace.history.set(GENERAL, [m1, m3, m4, m5, m6])
    fakeIngest.reset()

    await reconciler.reconcile()

    expect({
      quiet,
      healed: sentMessageIds(),
      deletes: fakeIngest.batches.flat().filter((op) => op.op === "message.delete"),
      historyTs: (await cursor())?.history_ts,
    }).toEqual({ quiet: [], healed: [id(m4), id(m6)], deletes: [], historyTs: m6.ts })
  })

  describe("a message memory refuses for good", () => {
    async function walkTwice(): Promise<unknown> {
      const outcome = await reconciler.backfill("U0SYNTHA1").then(
        () => "finished",
        (error: Error) => error.message
      )
      const firstWalk = sentMessageIds()
      fakeIngest.reset()
      beforeBatch = null
      await reconciler.reconcile()
      return { outcome, firstWalk, nextPass: sentMessageIds(), cursor: await cursor() }
    }

    test("3b. refused op by op, it is dropped and the rest of its page, its thread and the walk go on", async () => {
      fakeIngest.reject((op) => op.op === "message.upsert" && op.externalId === id(m3), "placement_changed")

      expect(await walkTwice()).toEqual({
        outcome: "finished",
        // The refused page goes out again one message at a time, which finds the refused one.
        firstWalk: [id(m2), id(m3), id(m2), id(m3), id(r1), id(r2), id(m4), id(m5)],
        nextPass: [],
        cursor: { history_ts: m5.ts, backfill_done: true, version: 3 },
      })
    })
  })

  test("5. a walk cut short after its second delivered page leaves the cursor there, and the next sends only what is newer", async () => {
    workspace.pageSize = 1
    workspace.replies.clear()
    delete m3.latest_reply
    let failed = false
    beforeBatch = async (ops) => {
      if (!failed && ops.some((op) => op.op === "message.upsert" && op.externalId === id(m4))) {
        failed = true
        throw new Error("memory went away")
      }
    }

    const crashed = await reconciler.backfill("U0SYNTHA1").catch((error: Error) => error.message)
    const interrupted = await cursor()
    const firstRun = sentMessageIds()
    fakeIngest.reset()
    await reconciler.backfill("U0SYNTHA1")

    // No walk over the 30 days has finished yet, so the next one reads them all again and drops m2 and m3 as unchanged.
    expect({ crashed, interrupted, firstRun, resumed: sentMessageIds(), final: await cursor() }).toEqual({
      crashed: "Backfill of U0SYNTHA1 failed in 1 of 1 conversations",
      interrupted: { history_ts: m3.ts, backfill_done: false, version: 2 },
      firstRun: [id(m2), id(m3)],
      resumed: [id(m4), id(m5)],
      final: { history_ts: m5.ts, backfill_done: true, version: 6 },
    })
  })

  test("7. a walk that loses its cursor to another writer stops without moving it", async () => {
    let raced = false
    beforeBatch = async (ops) => {
      if (!raced && ops.some((op) => op.op === "message.upsert")) {
        raced = true
        await db.pool.query(sql`
          UPDATE slack_conversation_cursors SET version = version + 1
          WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = ${GENERAL}
        `)
      }
    }

    await reconciler.backfill("U0SYNTHA1")

    expect({ messages: sentMessageIds(), cursor: await cursor() }).toEqual({
      messages: [id(m2), id(m3), id(r1), id(r2)],
      cursor: { history_ts: null, backfill_done: false, version: 1 },
    })
  })

  describe("a conversation memory cannot take", () => {
    let healthy: SyntheticMessage

    beforeEach(() => {
      workspace.channels.set(OPS, syntheticChannels().get(OPS)!)
      healthy = syntheticMessage(tsAgo(HOUR, 900), "U0SYNTHA2", "In a conversation memory takes")
      workspace.history.set(OPS, [healthy])
      beforeBatch = async (ops) => {
        if (ops.some((op) => op.op === "message.upsert" && op.containerExternalId === GENERAL)) {
          fakeIngest.answerNext(500, { error: "Internal error", code: "INTERNAL_ERROR" })
        }
      }
    })

    const untouched = { history_ts: null, backfill_done: false, version: 0 }

    test("9. reconcile carries on with the next conversation and finishes", async () => {
      const outcome = await reconciler.reconcile().then(
        () => "finished",
        (error: Error) => error.message
      )

      expect({ outcome, ops: sentMessageIds().filter((id) => id.startsWith(OPS)), cursor: await cursor() }).toEqual({
        outcome: "finished",
        ops: [`${OPS}:${healthy.ts}`],
        cursor: untouched,
      })
    })
  })

  test("12. a thread parent deleted while its event was lost is deleted from history's tombstone", async () => {
    await reconciler.backfill("U0SYNTHA1")
    const tombstone = syntheticMessage(m4.ts, "USLACKBOT", "This message was deleted.", {
      subtype: "tombstone",
      hidden: true,
      thread_ts: m4.ts,
      reply_count: 1,
      latest_reply: tsAgo(HOUR, 410),
    })
    workspace.history.set(GENERAL, [m1, m2, m3, tombstone, m5])
    fakeIngest.reset()

    await reconciler.reconcile()

    const aboutM4 = fakeIngest.batches
      .flat()
      .filter((op) => op.op === "message.delete" || (op.op === "message.upsert" && op.externalId === id(m4)))
    expect(aboutM4).toEqual([
      {
        op: "message.delete",
        externalId: id(m4),
        containerExternalId: GENERAL,
        deletedAt: expect.any(String),
        version: expect.any(Number),
      },
    ])
  })

  describe("a conversation memory has switched off", () => {
    let healthy: SyntheticMessage

    beforeEach(() => {
      workspace.channels.set(OPS, syntheticChannels().get(OPS)!)
      healthy = syntheticMessage(tsAgo(HOUR, 900), "U0SYNTHA2", "In a conversation memory reads")
      workspace.history.set(OPS, [healthy])
    })

    const readChannels = (method: string) => [
      ...new Set(fakeSlack.callsOf(method).map((call) => call.params.channel as string)),
    ]
    const containerOpsOf = (channelId: string) =>
      fakeIngest.batches
        .flat()
        .filter(
          (op) => (op.op === "container.upsert" || op.op === "container.members.set") && op.externalId === channelId
        )
        .map((op) => op.op)

    test("13. its history and replies are not read while its container and members go out; turned on, the next pass reads it", async () => {
      workspace.channels.set(GENERAL, { ...workspace.channels.get(GENERAL)!, is_private: true })
      workspace.members.set(GENERAL, ["U0SYNTHA1", "U0SYNTHA2"])
      fakeIngest.setOffList([GENERAL])

      await reconciler.reconcile()
      const whileOff = {
        history: readChannels("conversations.history"),
        replies: readChannels("conversations.replies"),
        containerOps: containerOpsOf(GENERAL),
        messages: sentMessageIds(),
        cursor: await cursor(),
      }

      fakeIngest.reset()
      fakeSlack.calls.length = 0
      await reconciler.reconcile()

      expect({
        whileOff,
        turnedOn: {
          history: readChannels("conversations.history"),
          messages: sentMessageIds(),
        },
      }).toEqual({
        whileOff: {
          history: [OPS],
          replies: [],
          containerOps: ["container.upsert", "container.members.set"],
          messages: [`${OPS}:${healthy.ts}`],
          cursor: undefined,
        },
        turnedOn: {
          history: [GENERAL, OPS],
          messages: [id(m2), id(m3), id(r1), id(r2), id(m4), id(m5)],
        },
      })
    })
  })

  const conversationOf = (op: IngestOp): string | null => {
    if (op.op === "container.upsert" || op.op === "container.members.set") return op.externalId
    if (op.op === "message.upsert" || op.op === "message.delete") return op.containerExternalId
    return null
  }
  const conversationsRead = () => [
    ...new Set(
      fakeSlack.calls.filter((call) => call.method.startsWith("conversations.")).map((call) => call.params.channel)
    ),
  ]
  async function mirror(rows: Array<{ channelId: string; kind: string; isPrivate: boolean; name: string | null }>) {
    for (const row of rows) {
      await db.pool.query(sql`
        INSERT INTO slack_channels (tenant_id, channel_id, kind, is_private, is_ext_shared, name, synced_at)
        VALUES (${SYNTHETIC_TENANT_ID}, ${row.channelId}, ${row.kind}, ${row.isPrivate}, false, ${row.name}, NOW())
      `)
    }
  }

  describe("with a channel allowlist", () => {
    test("20. backfill and reconcile read and deliver only listed conversations; a mention of another shows its id", async () => {
      const { reconciler: restricted } = compose(new ChannelAllowlist(new Set([GENERAL])))
      workspace.channels.set(OPS, syntheticChannels().get(OPS)!)
      workspace.history.set(OPS, [syntheticMessage(tsAgo(HOUR, 900), "U0SYNTHA2", "In a conversation off the list")])
      await mirror([{ channelId: OPS, kind: "channel", isPrivate: false, name: "ops" }])
      const mention = syntheticMessage(tsAgo(20 * 60, 600), "U0SYNTHA1", `See <#${OPS}|ops> and <#${GENERAL}>`)
      workspace.history.get(GENERAL)!.push(mention)

      await restricted.backfill("U0SYNTHA1")
      await restricted.reconcile()

      const ops = fakeIngest.batches.flat()
      expect({
        conversationsRead: conversationsRead(),
        delivered: [...new Set(ops.flatMap((op) => conversationOf(op) ?? []))],
        mention: ops.find((op) => op.op === "message.upsert" && op.externalId === id(mention)),
      }).toEqual({
        conversationsRead: [GENERAL],
        delivered: [GENERAL],
        mention: expect.objectContaining({
          markdown: `See [#${OPS}](channel:${OPS}) and [#general](channel:${GENERAL})`,
        }),
      })
    })
  })
})
