import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import { SlackEventRepository } from "../../src/events/repository"
import { ChannelAllowlist } from "../../src/slack/allowlist"
import { startBridgeTestApp, SYNTHETIC_TENANT_ID, type BridgeTestApp } from "../app"
import messageEvent from "../fixtures/events/message.json"
import { startFakeSocketMode, SYNTHETIC_APP_TOKEN, waitUntil, type FakeSocketMode } from "../support/fake-socket-mode"

function eventWith(eventId: string, changes: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...messageEvent, event_id: eventId, ...changes }
}

describe("Socket Mode", () => {
  let fake: FakeSocketMode
  let app: BridgeTestApp
  let appStopped = false

  beforeAll(async () => {
    fake = startFakeSocketMode()
    app = await startBridgeTestApp("socket_mode", {
      appToken: SYNTHETIC_APP_TOKEN,
      slackBaseUrl: fake.baseUrl,
      channelAllowlist: new ChannelAllowlist(new Set(["C0SYNTH01"])),
    })
    // Received events stay `received` with their job queued, as in the webhook tests.
    await app.bridge.queue.stop()
    await waitUntil("the first connection", () => fake.connections().length === 1)
  })

  afterAll(async () => {
    if (!appStopped) await app?.stop()
    await fake?.stop()
  })

  /** Each stored event's row and queued jobs, keyed by Slack `event_id`. */
  async function storedAndQueued() {
    const events = await app.db.pool.query<{ id: string; event_id: string }>(sql`
      SELECT id, event_id FROM slack_events WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    const stored: Record<string, unknown> = {}
    for (const row of events.rows) {
      const jobs = await app.db.pool.query<{ id: string; queue_name: string; payload: unknown }>(sql`
        SELECT id, queue_name, payload FROM queue_messages
        WHERE workspace_id = ${SYNTHETIC_TENANT_ID} AND payload->>'slackEventId' = ${row.id}
      `)
      stored[row.event_id] = {
        event: await SlackEventRepository.findById(app.db.pool, SYNTHETIC_TENANT_ID, row.id),
        jobs: jobs.rows,
      }
    }
    return stored
  }

  test("1. stores and queues an events_api envelope as a webhook delivery, and acknowledges it only once stored", async () => {
    const lock = await app.db.pool.connect()
    try {
      await lock.query("BEGIN")
      await lock.query("LOCK TABLE slack_events IN EXCLUSIVE MODE")
      fake.sendEvent("env-1", eventWith("Ev0SOCKET001"))
      await Bun.sleep(300)
      expect(fake.acks).not.toContain("env-1")
    } finally {
      await lock.query("ROLLBACK")
      lock.release()
    }
    await waitUntil("the ack of env-1", () => fake.acks.includes("env-1"))

    const { token: _verificationToken, ...withoutToken } = eventWith("Ev0SOCKET001")
    const stored = await storedAndQueued()
    const id = (stored.Ev0SOCKET001 as { event: { id: string } }).event.id
    expect(stored).toEqual({
      Ev0SOCKET001: {
        event: {
          id,
          tenantId: SYNTHETIC_TENANT_ID,
          eventId: "Ev0SOCKET001",
          eventType: "message",
          payload: withoutToken,
          status: "received",
          lastError: null,
          receivedAt: expect.any(Date),
          processedAt: null,
        },
        jobs: [
          {
            id: `queue_${id}`,
            queue_name: "slack.event",
            payload: { workspaceId: SYNTHETIC_TENANT_ID, slackEventId: id },
          },
        ],
      },
    })
  })

  test("2. without a signing secret the webhook route is not served", async () => {
    const response = await fetch(`${app.baseUrl}/slack/events`, { method: "POST", body: "{}" })

    expect(response.status).toBe(404)
  })

  test("3. a redelivered event, under a new envelope id, is acknowledged again and stored and queued once", async () => {
    fake.sendEvent("env-2a", eventWith("Ev0SOCKET002"))
    fake.sendEvent("env-2b", eventWith("Ev0SOCKET002"))
    await waitUntil("both acks", () => fake.acks.includes("env-2a") && fake.acks.includes("env-2b"))

    const stored = (await storedAndQueued()) as Record<string, { event: { id: string }; jobs: Array<{ id: string }> }>
    const id = stored.Ev0SOCKET002!.event.id
    expect(stored.Ev0SOCKET002!.jobs.map((job) => job.id)).toEqual([`queue_${id}`])
  })

  test("4. an event naming a conversation off the allowlist is acknowledged and not stored", async () => {
    fake.sendEvent("env-3", eventWith("Ev0SOCKET003", { event: { ...messageEvent.event, channel: "C0SYNTH02" } }))
    await waitUntil("the ack of env-3", () => fake.acks.includes("env-3"))

    expect(Object.keys(await storedAndQueued()).sort()).toEqual(["Ev0SOCKET001", "Ev0SOCKET002"])
  })

  test("5. a disconnect frame opens a fresh connection, and envelopes on it still land", async () => {
    fake.sendFrame({ type: "disconnect", reason: "refresh_requested", debug_info: { host: "synthetic" } })
    await waitUntil("the second connection", () => fake.connections().length === 2)

    fake.sendEvent("env-4", eventWith("Ev0SOCKET004"))
    await waitUntil("the ack of env-4", () => fake.acks.includes("env-4"))

    expect({
      opens: fake.opens(),
      connections: fake.connections(),
      stored: Object.keys(await storedAndQueued()).sort(),
    }).toEqual({
      opens: 2,
      connections: [{ closed: true }, { closed: false }],
      stored: ["Ev0SOCKET001", "Ev0SOCKET002", "Ev0SOCKET004"],
    })
  })

  test("6. stop closes the connection and opens no other", async () => {
    await app.stop()
    appStopped = true
    await Bun.sleep(1_500)

    expect({ opens: fake.opens(), connections: fake.connections() }).toEqual({
      opens: 2,
      connections: [{ closed: true }, { closed: true }],
    })
  })
})
