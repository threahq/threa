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
import { SlackTokenSession } from "../../src/slack/tokens"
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

  test("3. a reply to a thread whose parent is older than the overlap is still picked up", async () => {
    await reconciler.backfill("U0SYNTHA1")
    const r3 = syntheticMessage(tsAgo(60, 330), "U0SYNTHA2", "A late reply", { thread_ts: m3.ts })
    workspace.replies.get(`${GENERAL}:${m3.ts}`)!.push(r3)
    m3.latest_reply = r3.ts
    fakeIngest.reset()

    await reconciler.reconcile()

    expect({ messages: sentMessageIds(), thread: await threadCursor(m3.ts) }).toEqual({
      messages: [id(r3)],
      thread: r3.ts,
    })
  })

  test("3a. a lost reply to a thread quiet for over a day, and a lost edit older than a day, heal on the daily walk back over 30 days", async () => {
    workspace.replies.set(`${GENERAL}:${m3.ts}`, [r1])
    m3.reply_count = 1
    m3.latest_reply = r1.ts
    await reconciler.backfill("U0SYNTHA1")
    const r3 = syntheticMessage(tsAgo(60, 330), "U0SYNTHA2", "A late reply", { thread_ts: m3.ts })
    workspace.replies.get(`${GENERAL}:${m3.ts}`)!.push(r3)
    m3.reply_count = 2
    m3.latest_reply = r3.ts
    m2.edited = { user: "U0SYNTHA2", ts: tsAgo(90) }
    m2.text = "Five days back, edited"
    fakeIngest.reset()
    await reconciler.reconcile()
    const withinTheDay = sentMessageIds()

    await db.pool.query(sql`
      UPDATE slack_conversation_cursors SET deep_walked_at = NOW() - INTERVAL '25 hours'
      WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = ${GENERAL}
    `)
    fakeIngest.reset()
    await reconciler.reconcile()
    const aDayLater = sentMessageIds()
    fakeIngest.reset()
    await reconciler.reconcile()

    expect({
      withinTheDay,
      aDayLater,
      nextPass: sentMessageIds(),
      thread: await threadCursor(m3.ts),
    }).toEqual({
      withinTheDay: [],
      aDayLater: [id(m2), id(r3)],
      // The edited m2 is not sent again: the walk a day later recorded itself, so this pass reads back 24 hours only.
      nextPass: [],
      thread: r3.ts,
    })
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

    test("3c. refused as a whole batch, it is dropped the same way", async () => {
      beforeBatch = async (ops) => {
        if (ops.some((op) => op.op === "message.upsert" && op.externalId === id(m3))) {
          fakeIngest.answerNext(400, { error: "Validation failed", code: "VALIDATION_ERROR" })
        }
      }

      expect(await walkTwice()).toEqual({
        outcome: "finished",
        firstWalk: [id(m2), id(m3), id(m2), id(m3), id(r1), id(r2), id(m4), id(m5)],
        nextPass: [],
        cursor: { history_ts: m5.ts, backfill_done: true, version: 3 },
      })
    })
  })

  test("4. a 429 from Slack pauses the walk and it carries on", async () => {
    fakeSlack.rateLimitNext("conversations.history", 0)

    await reconciler.backfill("U0SYNTHA1")

    expect({
      messages: sentMessageIds(),
      historyCalls: fakeSlack.callsOf("conversations.history").length,
      historyTs: (await cursor())?.history_ts,
    }).toEqual({ messages: [id(m2), id(m3), id(r1), id(r2), id(m4), id(m5)], historyCalls: 3, historyTs: m5.ts })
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

  test("6. a conversation no installed user can read any more keeps its cursor", async () => {
    await reconciler.backfill("U0SYNTHA1")
    const before = await cursor()
    workspace.history.get(GENERAL)!.push(syntheticMessage(tsAgo(60, 700), "U0SYNTHA2", "Unreadable now"))
    fakeSlack.replyOnce("conversations.history", { ok: false, error: "not_in_channel" })
    fakeIngest.reset()

    await reconciler.reconcile()

    expect({ messages: sentMessageIds(), cursor: await cursor() }).toEqual({ messages: [], cursor: before })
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

  test("8. the directory sync delivers a deactivation whose user_change event was lost", async () => {
    await reconciler.backfill("U0SYNTHA1")
    const ada = workspace.users.get("U0SYNTHA1")!
    workspace.users.set("U0SYNTHA1", { ...ada, deleted: true, updated: (ada.updated as number) + 10 })
    fakeIngest.reset()

    await reconciler.reconcile()

    expect(fakeIngest.batches.flat().filter((op) => op.op === "author.upsert")).toEqual([
      expect.objectContaining({ externalId: "U0SYNTHA1", deactivated: true, version: (ada.updated as number) + 10 }),
    ])
  })

  test("8b. a directory sync whose changed authors memory refuses waits the six hours like any other", async () => {
    await reconciler.backfill("U0SYNTHA1")
    const ada = workspace.users.get("U0SYNTHA1")!
    workspace.users.set("U0SYNTHA1", { ...ada, real_name: "Ada Renamed", updated: (ada.updated as number) + 10 })
    await db.pool.query(sql`UPDATE slack_installation SET users_synced_at = NOW() - INTERVAL '7 hours'`)
    beforeBatch = async (ops) => {
      if (ops.every((op) => op.op === "author.upsert")) {
        fakeIngest.answerNext(400, { error: "Validation failed", code: "VALIDATION_ERROR" })
      }
    }
    fakeSlack.calls.length = 0

    await reconciler.reconcile()
    await reconciler.reconcile()

    expect(fakeSlack.callsOf("users.list").filter((call) => !call.params.cursor).length).toBe(1)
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

    test("10. backfill carries on with the next conversation, then fails so the queue retries it", async () => {
      const outcome = await reconciler.backfill("U0SYNTHA1").then(
        () => "finished",
        () => "threw"
      )

      expect({ outcome, ops: sentMessageIds().filter((id) => id.startsWith(OPS)), cursor: await cursor() }).toEqual({
        outcome: "threw",
        ops: [`${OPS}:${healthy.ts}`],
        cursor: untouched,
      })
    })
  })

  test("11. a channel made private, then public again, reaches memory on the next pass each time", async () => {
    await reconciler.reconcile()
    const containerOps = () =>
      fakeIngest.batches
        .flat()
        .filter(
          (op) => (op.op === "container.upsert" || op.op === "container.members.set") && op.externalId === GENERAL
        )
    const mirroredPrivate = async () =>
      (
        await db.pool.query<{ is_private: boolean }>(sql`
          SELECT is_private FROM slack_channels WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = ${GENERAL}
        `)
      ).rows[0]?.is_private

    workspace.channels.set(GENERAL, { ...workspace.channels.get(GENERAL)!, is_private: true })
    workspace.members.set(GENERAL, ["U0SYNTHA1"])
    fakeIngest.reset()
    await reconciler.reconcile()
    const madePrivate = { ops: containerOps(), mirrorPrivate: await mirroredPrivate() }

    workspace.channels.set(GENERAL, { ...workspace.channels.get(GENERAL)!, is_private: false })
    workspace.members.delete(GENERAL)
    fakeIngest.reset()
    await reconciler.reconcile()
    const madePublic = { ops: containerOps(), mirrorPrivate: await mirroredPrivate() }

    expect({ madePrivate, madePublic }).toEqual({
      madePrivate: {
        ops: [
          expect.objectContaining({ op: "container.upsert", visibility: "private" }),
          expect.objectContaining({ op: "container.members.set", memberExternalIds: ["U0SYNTHA1"] }),
        ],
        mirrorPrivate: true,
      },
      madePublic: {
        ops: [expect.objectContaining({ op: "container.upsert", visibility: "public" })],
        mirrorPrivate: false,
      },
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

  test("12a. a thread deleted with all its replies is forgotten, and the threads after it still heal", async () => {
    const laterTs = tsAgo(2 * DAY, 350)
    const q1 = syntheticMessage(tsAgo(3 * HOUR, 351), "U0SYNTHA2", "A reply to a later thread", { thread_ts: laterTs })
    const later = syntheticMessage(laterTs, "U0SYNTHA1", "A later thread parent", {
      thread_ts: laterTs,
      reply_count: 1,
      latest_reply: q1.ts,
    })
    workspace.history.set(GENERAL, [m1, m2, m3, later, m4, m5])
    workspace.replies.set(`${GENERAL}:${laterTs}`, [q1])
    await reconciler.backfill("U0SYNTHA1")

    workspace.history.set(GENERAL, [m1, m2, later, m4, m5])
    workspace.replies.delete(`${GENERAL}:${m3.ts}`)
    const q2 = syntheticMessage(tsAgo(60, 352), "U0SYNTHA1", "A late reply", { thread_ts: laterTs })
    workspace.replies.get(`${GENERAL}:${laterTs}`)!.push(q2)
    later.reply_count = 2
    later.latest_reply = q2.ts
    fakeIngest.reset()

    const outcome = await reconciler.backfill("U0SYNTHA1").then(
      () => "finished",
      (error: Error) => error.message
    )

    expect({
      outcome,
      messages: sentMessageIds(),
      deadThread: await threadCursor(m3.ts),
      laterThread: await threadCursor(laterTs),
    }).toEqual({ outcome: "finished", messages: [id(q2)], deadThread: undefined, laterThread: q2.ts })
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

    test("14. a conversation read, switched off, then on again gets what was posted while it was off", async () => {
      await reconciler.reconcile()
      fakeIngest.setOffList([GENERAL])
      const whileOff = syntheticMessage(tsAgo(10 * 60, 950), "U0SYNTHA2", "Posted while memory was off")
      workspace.history.get(GENERAL)!.push(whileOff)
      await reconciler.reconcile()
      const sentWhileOff = sentMessageIds().filter((messageId) => messageId === id(whileOff))

      fakeIngest.reset()
      await reconciler.reconcile()

      expect({ sentWhileOff, afterOn: sentMessageIds(), historyTs: (await cursor())?.history_ts }).toEqual({
        sentWhileOff: [],
        afterOn: [id(whileOff)],
        historyTs: whileOff.ts,
      })
    })

    test("15. without memory's off list a pass reads no history at all, and a backfill fails so it is retried", async () => {
      fakeIngest.failNextOffList(503)
      await reconciler.reconcile()
      const pass = {
        history: readChannels("conversations.history"),
        containerOps: [...containerOpsOf(GENERAL), ...containerOpsOf(OPS)],
      }
      fakeIngest.failNextOffList(503)
      const backfill = await reconciler.backfill("U0SYNTHA1").then(
        () => "finished",
        (error: Error) => error.message
      )

      expect({ pass, backfill, history: readChannels("conversations.history"), messages: sentMessageIds() }).toEqual({
        pass: { history: [], containerOps: ["container.upsert", "container.upsert"] },
        backfill: "Backfill of U0SYNTHA1 failed in 2 of 2 conversations",
        history: [],
        messages: [],
      })
    })

    test("16. switched off mid-walk, a later page still delivers its deletes while its cursor stays before the page", async () => {
      workspace.replies.clear()
      delete m3.latest_reply
      const tombstone = syntheticMessage(m4.ts, "USLACKBOT", "This message was deleted.", {
        subtype: "tombstone",
        hidden: true,
        thread_ts: m4.ts,
        reply_count: 1,
        latest_reply: tsAgo(HOUR, 410),
      })
      workspace.history.set(GENERAL, [m1, m2, m3, tombstone, m5])
      let pages = 0
      beforeBatch = async (ops) => {
        if (!ops.some((op) => op.op === "message.upsert" && op.containerExternalId === GENERAL)) return
        pages += 1
        if (pages === 2) {
          fakeIngest.reject((op) => op.op === "message.upsert" && op.containerExternalId === GENERAL, "container_off")
        }
      }

      await reconciler.reconcile()

      const aboutGeneral = fakeIngest.batches
        .flat()
        .flatMap((op) =>
          (op.op === "message.upsert" || op.op === "message.delete") && op.externalId.startsWith(`${GENERAL}:`)
            ? [`${op.op} ${op.externalId}`]
            : []
        )
      expect({
        aboutGeneral,
        replies: readChannels("conversations.replies"),
        historyTs: (await cursor())?.history_ts,
      }).toEqual({
        aboutGeneral: [
          `message.upsert ${id(m2)}`,
          `message.upsert ${id(m3)}`,
          `message.upsert ${id(m5)}`,
          `message.delete ${id(m4)}`,
        ],
        replies: [],
        historyTs: m3.ts,
      })
    })

    test("17. a public channel shared with another organization since the last pass is reported on the next one", async () => {
      await reconciler.reconcile()
      fakeIngest.reset()
      workspace.channels.set(GENERAL, { ...workspace.channels.get(GENERAL)!, is_ext_shared: true })
      await reconciler.reconcile()

      expect(
        fakeIngest.batches.flat().filter((op) => op.op === "container.upsert" && op.externalId === GENERAL)
      ).toEqual([expect.objectContaining({ external: true })])
    })
  })

  test("18. a conversation read in several pages reaches memory oldest first, each thread after its parent's page", async () => {
    const early = syntheticMessage(tsAgo(4 * DAY, 250), "U0SYNTHA2", "Four days back")
    const late = syntheticMessage(tsAgo(HOUR, 450), "U0SYNTHA1", "An hour back")
    const r3 = syntheticMessage(tsAgo(10 * 60, 330), "U0SYNTHA2", "A reply newer than the last page", {
      thread_ts: m3.ts,
    })
    workspace.replies.get(`${GENERAL}:${m3.ts}`)!.push(r3)
    m3.reply_count = 3
    m3.latest_reply = r3.ts
    workspace.history.set(GENERAL, [m1, m2, early, m3, m4, late, m5])

    await reconciler.backfill("U0SYNTHA1")

    expect({
      messages: sentMessageIds(),
      historyCalls: fakeSlack.callsOf("conversations.history").length,
      cursor: await cursor(),
    }).toEqual({
      messages: [id(m2), id(early), id(m3), id(m4), id(r1), id(r2), id(r3), id(late), id(m5)],
      historyCalls: 3,
      cursor: { history_ts: m5.ts, backfill_done: true, version: 3 },
    })
  })

  test("19. a walk whose read fails on a later page delivers nothing and leaves its cursor untouched", async () => {
    fakeSlack.replyOnce("conversations.history", {
      ok: true,
      messages: [m5, m4],
      has_more: true,
      response_metadata: { next_cursor: "2" },
    })
    fakeSlack.replyOnce("conversations.history", { ok: false, error: "internal_error" })

    const outcome = await reconciler.backfill("U0SYNTHA1").then(
      () => "finished",
      (error: Error) => error.message
    )

    expect({
      outcome,
      messages: sentMessageIds(),
      historyCalls: fakeSlack.callsOf("conversations.history").length,
      cursor: await cursor(),
    }).toEqual({
      outcome: "Backfill of U0SYNTHA1 failed in 1 of 1 conversations",
      messages: [],
      historyCalls: 2,
      cursor: { history_ts: null, backfill_done: false, version: 0 },
    })
  })

  const conversationOf = (op: IngestOp): string | null => {
    if (op.op === "container.upsert" || op.op === "container.members.set") return op.externalId
    if (op.op === "message.upsert" || op.op === "message.delete") return op.containerExternalId
    return null
  }
  const plannedPerConversation = (ops: IngestOp[]) =>
    ops.flatMap((op) => {
      const conversation = conversationOf(op)
      return conversation === null ? [] : [`${op.op} ${conversation}`]
    })
  const conversationsRead = () => [
    ...new Set(
      fakeSlack.calls.filter((call) => call.method.startsWith("conversations.")).map((call) => call.params.channel)
    ),
  ]
  const installerSession = () =>
    new SlackTokenSession({ pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, tokenSecret: SYNTHETIC_SLACK.tokenSecret }, [
      "U0SYNTHA1",
    ])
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

    test("21. member snapshots skip a private channel mirrored before it left the allowlist", async () => {
      const { planner } = compose(new ChannelAllowlist(new Set([GENERAL, "G0SYNTH01"])))
      const all = syntheticChannels()
      workspace.channels.set("C0SYNTH03", all.get("C0SYNTH03")!)
      workspace.channels.set("G0SYNTH01", all.get("G0SYNTH01")!)
      await mirror([
        { channelId: "C0SYNTH03", kind: "channel", isPrivate: true, name: "secret-plans" },
        { channelId: "G0SYNTH01", kind: "channel", isPrivate: true, name: "old-planning" },
      ])

      const plan = await planner.planMemberSnapshots(installerSession(), "U0SYNTHA1")

      expect({ conversationsRead: conversationsRead(), planned: plannedPerConversation(plan?.ops ?? []) }).toEqual({
        conversationsRead: ["G0SYNTH01"],
        planned: ["container.upsert G0SYNTH01", "container.members.set G0SYNTH01"],
      })
    })

    test("23. a pass hides a mirrored conversation off the list in memory before it reads anything", async () => {
      const { reconciler: restricted } = compose(new ChannelAllowlist(new Set([GENERAL])))
      await mirror([{ channelId: OPS, kind: "channel", isPrivate: false, name: "ops" }])

      await restricted.reconcile()

      expect(fakeIngest.batches[0]).toEqual([
        { op: "container.hidden.set", externalId: OPS, hidden: true, version: expect.any(Number) },
      ])
    })
  })

  test("22. a DM or group DM an earlier install mirrored is never read again; listing asks Slack for channels only", async () => {
    workspace.channels.set("C0SYNTH03", syntheticChannels().get("C0SYNTH03")!)
    await mirror([
      { channelId: "C0SYNTH03", kind: "channel", isPrivate: true, name: "secret-plans" },
      { channelId: "D0SYNTH09", kind: "dm", isPrivate: true, name: null },
      { channelId: "G0SYNTH09", kind: "group_dm", isPrivate: true, name: null },
    ])

    const plan = await compose(new ChannelAllowlist(null)).planner.planMemberSnapshots(installerSession(), "U0SYNTHA1")
    await reconciler.reconcile()

    expect({
      conversationsRead: conversationsRead().sort(),
      planned: plannedPerConversation(plan?.ops ?? []),
      listedTypes: [...new Set(fakeSlack.callsOf("users.conversations").map((call) => call.params.types))],
    }).toEqual({
      conversationsRead: [GENERAL, "C0SYNTH03"],
      planned: ["container.upsert C0SYNTH03", "container.members.set C0SYNTH03"],
      listedTypes: ["public_channel,private_channel"],
    })
  })
})
