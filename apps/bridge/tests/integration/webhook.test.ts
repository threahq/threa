import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { slackEventId, sql } from "@threahq/backend-common"
import { SlackEventRepository } from "../../src/events/repository"
import { ChannelAllowlist } from "../../src/slack/allowlist"
import { slackHeaders, startBridgeTestApp, SYNTHETIC_TENANT_ID, type BridgeTestApp } from "../app"
import messageEvent from "../fixtures/events/message.json"
import reactionEvent from "../fixtures/events/reaction_added.json"
import userChangeEvent from "../fixtures/events/user_change.json"

function eventWith(eventId: string, changes: Record<string, unknown> = {}) {
  return JSON.stringify({ ...messageEvent, event_id: eventId, ...changes })
}

describe("POST /slack/events", () => {
  let app: BridgeTestApp

  beforeAll(async () => {
    app = await startBridgeTestApp("webhook", { runQueue: false })
  })

  afterAll(async () => {
    await app.stop()
  })

  async function storedEvent(eventId: string) {
    const result = await app.db.pool.query<{ id: string }>(sql`
      SELECT id FROM slack_events WHERE tenant_id = ${SYNTHETIC_TENANT_ID} AND event_id = ${eventId}
    `)
    return result.rows[0] ? SlackEventRepository.findById(app.db.pool, SYNTHETIC_TENANT_ID, result.rows[0].id) : null
  }

  async function queuedJobs(slackEventId: string) {
    const result = await app.db.pool.query<{
      id: string
      queue_name: string
      workspace_id: string
      payload: unknown
    }>(sql`
      SELECT id, queue_name, workspace_id, payload FROM queue_messages
      WHERE workspace_id = ${SYNTHETIC_TENANT_ID} AND payload->>'slackEventId' = ${slackEventId}
    `)
    return result.rows
  }

  test("1. refuses a bad signature with 401 and stores nothing", async () => {
    const body = eventWith("Ev0SYNTHBAD1")

    const response = await app.postEvent(body, slackHeaders(body, { signingSecret: "not-the-signing-secret" }))

    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 401,
      body: { error: "Invalid Slack signature", code: "INVALID_SIGNATURE" },
    })
    expect(await storedEvent("Ev0SYNTHBAD1")).toBeNull()
  })

  test("2. refuses a correctly signed request older than five minutes with 401", async () => {
    const body = eventWith("Ev0SYNTHOLD1")

    const response = await app.postEvent(body, slackHeaders(body, { timestamp: Math.floor(Date.now() / 1000) - 301 }))

    expect(response.status).toBe(401)
    expect(await storedEvent("Ev0SYNTHOLD1")).toBeNull()
  })

  test("4. stores and enqueues a redelivered event_id once", async () => {
    const body = eventWith("Ev0SYNTHDUP1")

    const first = await app.postEvent(body)
    const retry = await app.postEvent(body, { ...slackHeaders(body), "x-slack-retry-num": "1" })

    expect([first.status, retry.status]).toEqual([200, 200])
    const stored = await storedEvent("Ev0SYNTHDUP1")
    const { token: _verificationToken, ...withoutToken } = JSON.parse(body) as Record<string, unknown>
    expect({ ...stored, payload: undefined }).toMatchObject({
      tenantId: SYNTHETIC_TENANT_ID,
      eventId: "Ev0SYNTHDUP1",
      eventType: "message",
      status: "received",
      lastError: null,
      processedAt: null,
    })
    expect(stored!.payload).toEqual(withoutToken)
    expect(await queuedJobs(stored!.id)).toEqual([
      {
        id: `queue_${stored!.id}`,
        queue_name: "slack.event",
        workspace_id: SYNTHETIC_TENANT_ID,
        payload: { workspaceId: SYNTHETIC_TENANT_ID, slackEventId: stored!.id },
      },
    ])
  })

  test("should queue a stored event when Slack redelivers it and no job exists", async () => {
    const body = eventWith("Ev0SYNTHHEAL1")
    const { token: _verificationToken, ...payload } = JSON.parse(body) as Record<string, unknown>
    const stored = await SlackEventRepository.insertIfAbsent(app.db.pool, {
      id: slackEventId(),
      tenantId: SYNTHETIC_TENANT_ID,
      eventId: "Ev0SYNTHHEAL1",
      eventType: "message",
      payload,
    })

    const retry = await app.postEvent(body, { ...slackHeaders(body), "x-slack-retry-num": "1" })

    expect({ status: retry.status, jobs: (await queuedJobs(stored.id)).map((job) => job.id) }).toEqual({
      status: 200,
      jobs: [`queue_${stored.id}`],
    })
  })

  test("should clear the stored payload when an event is delivered or skipped and keep it when dead", async () => {
    const payloads: Record<string, Record<string, unknown> | undefined> = {}
    for (const status of ["delivered", "skipped", "dead"] as const) {
      const payload = { event_id: `Ev0SYNTHSETTLE_${status}`, event: { text: "synthetic text" } }
      const stored = await SlackEventRepository.insertIfAbsent(app.db.pool, {
        id: slackEventId(),
        tenantId: SYNTHETIC_TENANT_ID,
        eventId: payload.event_id,
        eventType: "message",
        payload,
      })
      await SlackEventRepository.settle(app.db.pool, {
        tenantId: SYNTHETIC_TENANT_ID,
        id: stored.id,
        status,
        detail: null,
      })
      payloads[status] = (await SlackEventRepository.findById(app.db.pool, SYNTHETIC_TENANT_ID, stored.id))?.payload
    }

    expect(payloads).toEqual({
      delivered: {},
      skipped: {},
      dead: { event_id: "Ev0SYNTHSETTLE_dead", event: { text: "synthetic text" } },
    })
  })

  test("6. acknowledges another tenant's event with x-slack-no-retry and stores nothing", async () => {
    const body = eventWith("Ev0SYNTHOTH1", {
      team_id: "T0OTHER00",
      authorizations: [{ enterprise_id: null, team_id: "T0OTHER00", user_id: "U0OTHERA1", is_bot: false }],
    })

    const response = await app.postEvent(body)

    expect({ status: response.status, noRetry: response.headers.get("x-slack-no-retry") }).toEqual({
      status: 200,
      noRetry: "1",
    })
    expect(await storedEvent("Ev0SYNTHOTH1")).toBeNull()
  })
})

describe("POST /slack/events with a channel allowlist", () => {
  let app: BridgeTestApp

  beforeAll(async () => {
    app = await startBridgeTestApp("webhook_allowlist", {
      runQueue: false,
      channelAllowlist: new ChannelAllowlist(new Set(["C0SYNTH01"])),
    })
  })

  afterAll(async () => {
    await app.stop()
  })

  /** Each stored event's type with whether its job is queued. */
  async function storedAndQueued(): Promise<Record<string, { eventType: string; queued: boolean }>> {
    const result = await app.db.pool.query<{ event_id: string; event_type: string; queued: boolean }>(sql`
      SELECT e.event_id, e.event_type, EXISTS (
        SELECT 1 FROM queue_messages q WHERE q.workspace_id = e.tenant_id AND q.id = 'queue_' || e.id
      ) AS queued
      FROM slack_events e WHERE e.tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    return Object.fromEntries(
      result.rows.map((row) => [row.event_id, { eventType: row.event_type, queued: row.queued }])
    )
  }

  test("9. stores and enqueues events of listed conversations and those naming none; acknowledges the rest unstored", async () => {
    const posts = {
      listed: eventWith("Ev0SYNTHALW1"),
      unlistedMessage: eventWith("Ev0SYNTHALW2", { event: { ...messageEvent.event, channel: "C0SYNTH02" } }),
      unlistedReaction: JSON.stringify({
        ...reactionEvent,
        event_id: "Ev0SYNTHALW3",
        event: { ...reactionEvent.event, item: { ...reactionEvent.event.item, channel: "C0SYNTH02" } },
      }),
      unlistedRename: JSON.stringify({
        ...messageEvent,
        event_id: "Ev0SYNTHALW4",
        event: { type: "channel_rename", channel: { id: "C0SYNTH02", name: "renamed", created: 1765000000 } },
      }),
      noConversation: JSON.stringify({ ...userChangeEvent, event_id: "Ev0SYNTHALW5" }),
    }

    const statuses: Record<string, number> = {}
    for (const [name, body] of Object.entries(posts)) statuses[name] = (await app.postEvent(body)).status

    expect({ statuses, stored: await storedAndQueued() }).toEqual({
      statuses: { listed: 200, unlistedMessage: 200, unlistedReaction: 200, unlistedRename: 200, noConversation: 200 },
      stored: {
        Ev0SYNTHALW1: { eventType: "message", queued: true },
        Ev0SYNTHALW5: { eventType: "user_change", queued: true },
      },
    })
  })
})
