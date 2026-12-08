import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { slackEventId, sql } from "@threahq/backend-common"
import type { IngestOp } from "@threahq/types"
import { SlackEventRepository } from "../../src/events/repository"
import { BridgeJobQueues } from "../../src/jobs"
import { ChannelAllowlist } from "../../src/slack/allowlist"
import { MemoryIngestClient } from "../../src/target/memory-ingest-client"
import { startBridgeTestApp, SYNTHETIC_TENANT_ID, type BridgeTestApp } from "../app"
import messageEvent from "../fixtures/events/message.json"
import { FAKE_INTEGRATION_KEY, startFakeIngest, type FakeIngest } from "../support/fake-ingest"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import {
  installSyntheticTokens,
  routeSyntheticWorkspace,
  syntheticToken,
  type SyntheticWorkspace,
} from "../support/synthetic-workspace"

const ADA = {
  op: "author.upsert",
  externalId: "U0SYNTHA1",
  externalTeamId: "T0SYNTH00",
  name: "Ada",
  timezone: "Europe/Stockholm",
  locale: "en-US",
  guest: false,
  external: false,
  deactivated: false,
  version: 1764000001,
} satisfies IngestOp
const HELLO = {
  op: "message.upsert",
  externalId: "C0SYNTH01:1765000000.000100",
  containerExternalId: "C0SYNTH01",
  threadParentExternalId: null,
  authorExternalId: "U0SYNTHA1",
  createdAt: "2025-12-06T05:46:40.000Z",
  editedAt: null,
  orderKey: 1765000000000100,
  markdown: "Synthetic hello from the general channel",
  permalink: "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000000000100",
  version: 1765000000000100,
} satisfies IngestOp
const EDITED = {
  ...HELLO,
  editedAt: "2025-12-06T05:51:40.000Z",
  markdown: "Synthetic hello from the general channel, edited",
  version: 1765000300000000,
}
/** A snapshot's version is the bridge clock at the read; normalize.test.ts pins it under a frozen clock. */
const container = (externalId: string, fields: { kind: string; visibility: string; name: string | null }) => ({
  op: "container.upsert",
  externalId,
  external: false,
  ...fields,
  version: expect.any(Number),
})
const GENERAL = container("C0SYNTH01", { kind: "channel", visibility: "public", name: "general" })

interface EventState {
  id: string
  status: string
  last_error: string | null
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + 20_000
  for (;;) {
    const value = await read()
    if (done(value)) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}; last saw ${JSON.stringify(value)}`)
    await Bun.sleep(50)
  }
}

describe("slack.event delivery", () => {
  let app: BridgeTestApp
  let fakeSlack: FakeSlack
  let fakeIngest: FakeIngest
  let workspace: SyntheticWorkspace

  beforeAll(async () => {
    fakeSlack = startFakeSlack()
    fakeIngest = startFakeIngest()
    app = await startBridgeTestApp("delivery", {
      target: new MemoryIngestClient({ baseUrl: fakeIngest.baseUrl, integrationKey: FAKE_INTEGRATION_KEY }),
      slackBaseUrl: fakeSlack.baseUrl,
    })
  })

  afterAll(async () => {
    await app?.stop()
    await fakeIngest?.stop()
    await fakeSlack?.stop()
  })

  beforeEach(async () => {
    await app.db.pool.query(
      sql`TRUNCATE slack_users, slack_channels, slack_installation, slack_events, slack_user_tokens`
    )
    await installSyntheticTokens(app.db.pool, ["U0SYNTHA1", "U0SYNTHA2"])
    workspace = routeSyntheticWorkspace(fakeSlack)
    fakeIngest.reset()
  })

  /** Untyped, so expectations can hold asymmetric matchers for the clock-versioned fields. */
  const sent = (): unknown[][] => fakeIngest.batches

  async function post(name: string, eventChanges: Record<string, unknown> = {}, eventId?: string): Promise<string> {
    const payload = (await Bun.file(new URL(`../fixtures/events/${name}.json`, import.meta.url)).json()) as {
      event_id: string
      event: Record<string, unknown>
    }
    const body = { ...payload, event_id: eventId ?? payload.event_id, event: { ...payload.event, ...eventChanges } }
    const response = await app.postEvent(JSON.stringify(body))
    expect(response.status).toBe(200)
    return body.event_id
  }

  async function eventState(eventId: string): Promise<EventState | undefined> {
    const result = await app.db.pool.query<EventState>(sql`
      SELECT id, status, last_error FROM slack_events WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND event_id = ${eventId}
    `)
    return result.rows[0]
  }

  function settled(eventId: string): Promise<EventState | undefined> {
    return waitFor(
      () => eventState(eventId),
      (row) => row !== undefined && row.status !== "received",
      `${eventId} to settle`
    )
  }

  async function job(eventId: string): Promise<{ failed_count: number; dlq_at: Date | null } | undefined> {
    const row = await eventState(eventId)
    const result = await app.db.pool.query<{ failed_count: number; dlq_at: Date | null }>(sql`
      SELECT failed_count, dlq_at FROM queue_messages WHERE workspace_id = ${SYNTHETIC_TENANT_ID} AND id = ${`queue_${row?.id}`}
    `)
    return result.rows[0]
  }

  /** Waits for the job's `failures`th failure, then makes it due now instead of after its backoff. */
  async function retryNow(eventId: string, failures: number, failedCount = failures): Promise<void> {
    await waitFor(
      () => job(eventId),
      (row) => (row?.failed_count ?? 0) >= failures,
      `failure ${failures}`
    )
    const row = await eventState(eventId)
    await app.db.pool.query(sql`
      UPDATE queue_messages SET process_after = NOW(), failed_count = ${failedCount}
      WHERE workspace_id = ${SYNTHETIC_TENANT_ID} AND id = ${`queue_${row?.id}`}
    `)
  }

  async function tokenUserIds(): Promise<string[]> {
    const result = await app.db.pool.query<{ slack_user_id: string }>(sql`
      SELECT slack_user_id FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID} ORDER BY slack_user_id
    `)
    return result.rows.map((row) => row.slack_user_id)
  }

  test("1. a message reaches memory as one batch and the mirror records what memory acknowledged", async () => {
    const eventId = await post("message")
    const state = await settled(eventId)
    const mirror = await app.db.pool.query(sql`
      SELECT
        (SELECT json_agg(json_build_object('id', slack_user_id, 'delivered', delivered_version::text))
         FROM slack_users WHERE tenant_id = ${SYNTHETIC_TENANT_ID}) AS users,
        (SELECT json_agg(channel_id) FROM slack_channels WHERE tenant_id = ${SYNTHETIC_TENANT_ID}) AS channels
    `)
    expect({
      state: { status: state?.status, lastError: state?.last_error },
      batches: sent(),
      mirror: mirror.rows[0],
    }).toEqual({
      state: { status: "delivered", lastError: null },
      batches: [[ADA, GENERAL, HELLO]],
      mirror: { users: [{ id: "U0SYNTHA1", delivered: "1764000001" }], channels: ["C0SYNTH01"] },
    })
  })

  test("2. an author and container memory already acknowledged are not sent again", async () => {
    await settled(await post("message"))
    const edited = await settled(await post("message_changed"))
    expect({ status: edited?.status, batches: sent() }).toEqual({
      status: "delivered",
      batches: [[ADA, GENERAL, HELLO], [EDITED]],
    })
  })

  test("3. memory answering 503 twice is retried by the queue until it accepts", async () => {
    fakeIngest.answerNext(503)
    fakeIngest.answerNext(503)
    const eventId = await post("message")
    await retryNow(eventId, 1)
    await retryNow(eventId, 2)
    const state = await settled(eventId)
    expect({ status: state?.status, batches: sent() }).toEqual({
      status: "delivered",
      batches: [
        [ADA, GENERAL, HELLO],
        [ADA, GENERAL, HELLO],
        [ADA, GENERAL, HELLO],
      ],
    })
  })

  test("3b. memory refusing the integration key is retried by the queue, so a key fixed in time loses nothing", async () => {
    fakeIngest.answerNext(401, { error: "Invalid key", code: "INVALID_API_KEY" })
    fakeIngest.answerNext(403, { error: "Forbidden", code: "FORBIDDEN" })
    const eventId = await post("message")
    await retryNow(eventId, 1)
    await retryNow(eventId, 2)
    const state = await settled(eventId)
    expect({ status: state?.status, batches: sent() }).toEqual({
      status: "delivered",
      batches: [
        [ADA, GENERAL, HELLO],
        [ADA, GENERAL, HELLO],
        [ADA, GENERAL, HELLO],
      ],
    })
  })

  test("4. placement_changed is final: the event is dead at once with the refusal, never retried", async () => {
    fakeIngest.reject((op) => op.op === "message.upsert", "placement_changed")
    const eventId = await post("message")
    const state = await settled(eventId)
    expect({ state, batches: fakeIngest.batches.length, job: await job(eventId) }).toEqual({
      state: {
        id: expect.any(String),
        status: "dead",
        last_error:
          'placement_changed: [{"code":"placement_changed","op":"message.upsert","externalId":"C0SYNTH01:1765000000.000100"}]',
      },
      batches: 1,
      job: { failed_count: 0, dlq_at: null },
    })
  })

  test("5. unknown_container makes the bridge read the container again and retry the message behind it", async () => {
    await settled(await post("message"))
    fakeIngest.reject((op) => op.op === "message.upsert", "unknown_container", 1)
    const state = await settled(await post("message_changed"))
    expect({ status: state?.status, batches: sent() }).toEqual({
      status: "delivered",
      batches: [[ADA, GENERAL, HELLO], [EDITED], [GENERAL, EDITED]],
    })
  })

  test("5b. an op memory still rejects after the refresh makes the event dead and leaves the mirror as it was", async () => {
    fakeIngest.reject((op) => op.op === "message.upsert", "unknown_author")
    const state = await settled(await post("message"))
    const mirror = await app.db.pool.query(sql`
      SELECT
        (SELECT json_agg(json_build_object('id', slack_user_id, 'delivered', delivered_version::text))
         FROM slack_users WHERE tenant_id = ${SYNTHETIC_TENANT_ID}) AS users,
        (SELECT json_agg(channel_id) FROM slack_channels WHERE tenant_id = ${SYNTHETIC_TENANT_ID}) AS channels
    `)
    expect({ status: state?.status, batches: sent(), mirror: mirror.rows[0] }).toEqual({
      status: "dead",
      batches: [
        [ADA, GENERAL, HELLO],
        [ADA, HELLO],
      ],
      mirror: { users: [{ id: "U0SYNTHA1", delivered: "0" }], channels: null },
    })
  })

  test("6. a batch memory refuses with 400 is dead with memory's details", async () => {
    fakeIngest.answerNext(400, {
      error: "Validation failed",
      code: "VALIDATION_ERROR",
      details: { issues: [{ path: ["ops", 2, "markdown"], message: "Too long" }] },
    })
    const state = await settled(await post("message"))
    expect({ status: state?.status, lastError: state?.last_error }).toEqual({
      status: "dead",
      lastError: 'VALIDATION_ERROR: {"issues":[{"path":["ops",2,"markdown"],"message":"Too long"}]}',
    })
  })

  test("7. an event still failing when its retries run out is dead through the DLQ hook", async () => {
    fakeIngest.answerNext(503)
    fakeIngest.answerNext(503)
    const eventId = await post("message")
    await retryNow(eventId, 1, 11)
    const state = await settled(eventId)
    expect({ state, dlq: (await job(eventId))?.dlq_at instanceof Date }).toEqual({
      state: {
        id: expect.any(String),
        status: "dead",
        last_error: "retries_exhausted: Memory ingest answered HTTP 503",
      },
      dlq: true,
    })
  })

  test("8. message_deleted delivers the delete", async () => {
    const state = await settled(await post("message_deleted"))
    expect({ status: state?.status, batches: sent() }).toEqual({
      status: "delivered",
      batches: [
        [
          {
            op: "message.delete",
            externalId: "C0SYNTH01:1765000000.000100",
            containerExternalId: "C0SYNTH01",
            deletedAt: "2025-12-06T05:53:20.000Z",
            version: 1765000400000500,
          },
        ],
      ],
    })
  })

  test("9. a bot's message is skipped with its reason and sends nothing", async () => {
    const state = await settled(await post("bot_message"))
    expect({ status: state?.status, lastError: state?.last_error, batches: sent() }).toEqual({
      status: "skipped",
      lastError: "bot_message",
      batches: [],
    })
  })

  test("10. a private channel's membership change delivers its people", async () => {
    workspace.members.set("C0SYNTH03", ["U0SYNTHA1", "U0SYNTHB1"])
    const state = await settled(await post("member_left_channel"))
    expect({ status: state?.status, batches: sent() }).toEqual({
      status: "delivered",
      batches: [
        [
          ADA,
          container("C0SYNTH03", { kind: "channel", visibility: "private", name: "secret-plans" }),
          {
            op: "container.members.set",
            externalId: "C0SYNTH03",
            memberExternalIds: ["U0SYNTHA1"],
            version: expect.any(Number),
          },
        ],
      ],
    })
  })

  test("10b. the last installed member leaving a private channel empties its members in memory; one back restores them", async () => {
    workspace.members.set("C0SYNTH03", ["U0SYNTHA1", "U0SYNTHB1"])
    await settled(await post("member_left_channel"))
    workspace.members.set("C0SYNTH03", ["U0SYNTHB1"])
    const left = await settled(await post("member_left_channel", { type: "group_left" }, "Ev0SYNTH0012"))
    // Bo is back in the channel, but the join event was lost: their first message brings a fresh snapshot.
    workspace.members.set("C0SYNTH03", ["U0SYNTHA2", "U0SYNTHB1"])
    const posted = await settled(
      await post("message", { channel: "C0SYNTH03", user: "U0SYNTHA2", channel_type: "group" }, "Ev0SYNTH0013")
    )

    const memberSets = sent()
      .flat()
      .filter((op) => (op as IngestOp).op === "container.members.set") as Array<{ version: number }>
    expect({
      left: left?.status,
      posted: posted?.status,
      batches: sent().slice(1),
      versionsRise: memberSets.every((op, index) => index === 0 || op.version > memberSets[index - 1]!.version),
    }).toEqual({
      left: "delivered",
      posted: "delivered",
      batches: [
        [{ op: "container.members.set", externalId: "C0SYNTH03", memberExternalIds: [], version: expect.any(Number) }],
        [
          { ...ADA, externalId: "U0SYNTHA2", name: "Bo", version: 1764000002 },
          container("C0SYNTH03", { kind: "channel", visibility: "private", name: "secret-plans" }),
          {
            op: "container.members.set",
            externalId: "C0SYNTH03",
            memberExternalIds: ["U0SYNTHA2"],
            version: expect.any(Number),
          },
          expect.objectContaining({ op: "message.upsert", containerExternalId: "C0SYNTH03" }),
        ],
      ],
      versionsRise: true,
    })
  })

  test("11. a reactivated user gets their author back ahead of fresh snapshots of their private conversations", async () => {
    const cy = { ...ADA, externalId: "U0SYNTHA3", name: "Cy Renamed", locale: "sv-SE", guest: true }
    const deactivatedUser = { ...workspace.users.get("U0SYNTHA3"), deleted: true, updated: 1765001000 }
    await settled(await post("user_change", { user: deactivatedUser }, "Ev0SYNTH0101"))
    await settled(
      await post(
        "member_left_channel",
        { type: "member_joined_channel", channel: "G0SYNTH01", user: "U0SYNTHA3" },
        "Ev0SYNTH0102"
      )
    )
    const reactivated = await settled(await post("user_change"))

    const batches = await waitFor(
      async () => sent(),
      (all) => all.length >= 4,
      "the member snapshots"
    )
    const oldPlanning = container("G0SYNTH01", { kind: "channel", visibility: "private", name: "old-planning" })
    const oldPlanningMembers = {
      op: "container.members.set",
      externalId: "G0SYNTH01",
      memberExternalIds: ["U0SYNTHA1", "U0SYNTHA2", "U0SYNTHA3"],
      version: expect.any(Number),
    }
    // The snapshots job is enqueued while the reactivating event is still delivering, so their batches may land in either order.
    const [deactivation, groupJoin, ...afterReactivation] = batches
    expect({
      status: reactivated?.status,
      batches: [deactivation, groupJoin, ...afterReactivation.sort((a, b) => a.length - b.length)],
    }).toEqual({
      status: "delivered",
      batches: [
        [{ ...ADA, externalId: "U0SYNTHA3", name: "Cy", deactivated: true, guest: true, version: 1765001000 }],
        [ADA, { ...ADA, externalId: "U0SYNTHA2", name: "Bo", version: 1764000002 }, oldPlanning, oldPlanningMembers],
        [{ ...cy, version: 1765001100 }],
        [{ ...cy, version: 1765001100 }, oldPlanning, oldPlanningMembers],
      ],
    })
  })

  test("12. a token Slack reports dead is revoked in memory and deleted once memory acknowledges, not before", async () => {
    workspace.deadTokens.add(syntheticToken("U0SYNTHA1"))
    fakeIngest.answerNext(503)
    const eventId = await post("message")
    await retryNow(eventId, 1)
    const tokensAfterFailure = await tokenUserIds()
    const state = await settled(eventId)
    const revoke = { op: "user.revoke_keys", externalId: "U0SYNTHA1", occurredAt: expect.any(String) }
    expect({ status: state?.status, tokensAfterFailure, tokens: await tokenUserIds(), batches: sent() }).toEqual({
      status: "delivered",
      tokensAfterFailure: ["U0SYNTHA1", "U0SYNTHA2"],
      tokens: ["U0SYNTHA2"],
      batches: [
        [ADA, GENERAL, HELLO, revoke],
        [ADA, GENERAL, HELLO, revoke],
      ],
    })
  })

  async function memoryOff(channelId: string): Promise<boolean | undefined> {
    const result = await app.db.pool.query<{ memory_off: boolean }>(sql`
      SELECT memory_off FROM slack_channels WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = ${channelId}
    `)
    return result.rows[0]?.memory_off
  }

  test("13. in a conversation memory has off, a message is skipped conversation_off and its delete is delivered", async () => {
    await app.db.pool.query(sql`
      INSERT INTO slack_channels (tenant_id, channel_id, kind, is_private, is_ext_shared, name, synced_at, memory_off)
      VALUES (${SYNTHETIC_TENANT_ID}, 'C0SYNTH01', 'channel', false, false, 'general', NOW(), true)
    `)
    fakeSlack.calls.length = 0
    const message = await settled(await post("message"))
    const deleted = await settled(await post("message_deleted"))
    expect({
      message: { status: message?.status, lastError: message?.last_error },
      deleted: deleted?.status,
      batches: sent(),
      slackReads: fakeSlack.calls.map((call) => call.method),
    }).toEqual({
      message: { status: "skipped", lastError: "conversation_off" },
      deleted: "delivered",
      batches: [
        [
          {
            op: "message.delete",
            externalId: "C0SYNTH01:1765000000.000100",
            containerExternalId: "C0SYNTH01",
            deletedAt: "2025-12-06T05:53:20.000Z",
            version: 1765000400000500,
          },
        ],
      ],
      slackReads: [],
    })
  })

  test("15. a settled event keeps its Slack payload only when it is dead", async () => {
    const payloadKeys = async (eventId: string) => {
      const result = await app.db.pool.query<{ status: string; payload: Record<string, unknown> }>(sql`
        SELECT status, payload FROM slack_events WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND event_id = ${eventId}
      `)
      return { status: result.rows[0]?.status, kept: Object.keys(result.rows[0]?.payload ?? {}).length > 0 }
    }
    const delivered = await post("message", {}, "Ev0SYNTHKEEP1")
    await settled(delivered)
    await app.db.pool.query(sql`
      UPDATE slack_channels SET memory_off = true WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = 'C0SYNTH01'
    `)
    const skipped = await post("message", { ts: "1765000001.000200" }, "Ev0SYNTHKEEP2")
    await settled(skipped)
    await app.db.pool.query(sql`
      UPDATE slack_channels SET memory_off = false WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND channel_id = 'C0SYNTH01'
    `)
    fakeIngest.reject((op) => op.op === "message.upsert", "placement_changed")
    const dead = await post("message", { ts: "1765000002.000300" }, "Ev0SYNTHKEEP3")
    await settled(dead)

    expect({
      delivered: await payloadKeys(delivered),
      skipped: await payloadKeys(skipped),
      dead: await payloadKeys(dead),
    }).toEqual({
      delivered: { status: "delivered", kept: false },
      skipped: { status: "skipped", kept: false },
      dead: { status: "dead", kept: true },
    })
  })

  test("14. container_off marks the conversation off in the mirror; the event is skipped, never refreshed or retried", async () => {
    fakeIngest.reject((op) => op.op === "message.upsert", "container_off")
    const eventId = await post("message")
    const state = await settled(eventId)
    expect({
      state: { status: state?.status, lastError: state?.last_error },
      batches: sent(),
      job: await job(eventId),
      memoryOff: await memoryOff("C0SYNTH01"),
    }).toEqual({
      state: { status: "skipped", lastError: "conversation_off" },
      batches: [[ADA, GENERAL, HELLO]],
      job: { failed_count: 0, dlq_at: null },
      memoryOff: true,
    })
  })
})

describe("slack.event delivery with a channel allowlist", () => {
  let app: BridgeTestApp
  let fakeSlack: FakeSlack
  let fakeIngest: FakeIngest

  beforeAll(async () => {
    fakeSlack = startFakeSlack()
    fakeIngest = startFakeIngest()
    app = await startBridgeTestApp("delivery_allowlist", {
      target: new MemoryIngestClient({ baseUrl: fakeIngest.baseUrl, integrationKey: FAKE_INTEGRATION_KEY }),
      slackBaseUrl: fakeSlack.baseUrl,
      channelAllowlist: new ChannelAllowlist(new Set(["C0SYNTH01"])),
    })
    await installSyntheticTokens(app.db.pool, ["U0SYNTHA1", "U0SYNTHA2"])
    routeSyntheticWorkspace(fakeSlack)
  })

  afterAll(async () => {
    await app?.stop()
    await fakeIngest?.stop()
    await fakeSlack?.stop()
  })

  function settled(eventId: string): Promise<EventState | undefined> {
    return waitFor(
      async () =>
        (
          await app.db.pool.query<EventState>(sql`
            SELECT id, status, last_error FROM slack_events
            WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND event_id = ${eventId}
          `)
        ).rows[0],
      (row) => row !== undefined && row.status !== "received",
      `${eventId} to settle`
    )
  }

  /** Stores and enqueues an envelope as the route did before the allowlist left its conversation out. */
  async function storeAsBeforeTheList(envelope: typeof messageEvent): Promise<void> {
    const { token: _verificationToken, ...payload } = envelope
    const stored = await SlackEventRepository.insertIfAbsent(app.db.pool, {
      id: slackEventId(),
      tenantId: SYNTHETIC_TENANT_ID,
      eventId: payload.event_id,
      eventType: payload.event.type,
      payload,
    })
    await app.bridge.queue.send(
      BridgeJobQueues.SLACK_EVENT,
      { workspaceId: SYNTHETIC_TENANT_ID, slackEventId: stored.id },
      { messageId: `queue_${stored.id}` }
    )
  }

  test("16. a listed conversation's message is delivered; one stored for an unlisted conversation is skipped without a Slack call", async () => {
    expect((await app.postEvent(JSON.stringify(messageEvent))).status).toBe(200)
    const listed = await settled(messageEvent.event_id)
    const callsBefore = fakeSlack.calls.length
    const unlistedEnvelope = {
      ...messageEvent,
      event_id: "Ev0SYNTHALW9",
      event: { ...messageEvent.event, channel: "C0SYNTH02" },
    }
    await storeAsBeforeTheList(unlistedEnvelope)
    const unlisted = await settled(unlistedEnvelope.event_id)

    expect({
      listed: { status: listed?.status, lastError: listed?.last_error },
      unlisted: { status: unlisted?.status, lastError: unlisted?.last_error },
      slackCallsForUnlisted: fakeSlack.calls.slice(callsBefore).map((call) => call.method),
      batches: fakeIngest.batches as unknown[][],
    }).toEqual({
      listed: { status: "delivered", lastError: null },
      unlisted: { status: "skipped", lastError: "conversation_not_allowed" },
      slackCallsForUnlisted: [],
      batches: [[ADA, GENERAL, HELLO]],
    })
  })

  test("17. a listed conversation's message loses the messages it quotes from unlisted conversations", async () => {
    const ts = "1765000100.000200"
    const quoting = {
      ...messageEvent,
      event_id: "Ev0SYNTHALW8",
      event: {
        ...messageEvent.event,
        ts,
        event_ts: ts,
        text: "Take a look",
        attachments: [
          { is_share: true, channel_id: "C0SYNTH03", author_name: "Bo", text: "Synthetic secret plan" },
          { is_msg_unfurl: true, text: "Synthetic quote that names no source" },
          { is_share: true, channel_id: "C0SYNTH01", author_name: "Ada", text: "Synthetic earlier hello" },
          { title: "Synthetic docs", title_link: "https://example.com/docs", text: "Synthetic page summary" },
        ],
      },
    }
    expect((await app.postEvent(JSON.stringify(quoting))).status).toBe(200)
    const event = await settled(quoting.event_id)

    expect({ status: event?.status, batch: fakeIngest.batches.at(-1) as unknown[] }).toEqual({
      status: "delivered",
      batch: [
        {
          ...HELLO,
          externalId: `C0SYNTH01:${ts}`,
          createdAt: "2025-12-06T05:48:20.000Z",
          orderKey: 1765000100000200,
          markdown:
            "Take a look\n\nAda\nSynthetic earlier hello\n\n**[Synthetic docs](https://example.com/docs)**\nSynthetic page summary",
          permalink: "https://synthetic-team.slack.com/archives/C0SYNTH01/p1765000100000200",
          version: 1765000100000200,
        },
      ],
    })
  })
})
