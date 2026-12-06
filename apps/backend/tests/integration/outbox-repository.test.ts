import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { withTestTransaction } from "./setup"
import { OutboxRepository as BaseOutboxRepository } from "@threahq/backend-common"
import { OutboxRepository } from "../../src/lib/outbox"
import { setupTestDatabase } from "./setup"

describe("OutboxRepository", () => {
  let pool: Pool

  async function listTrackedOutboxIds(
    client: Parameters<typeof withTestTransaction>[1] extends (client: infer T) => Promise<unknown> ? T : never,
    ids: bigint[]
  ) {
    const result = await client.query<{ id: string }>(
      "SELECT id FROM outbox WHERE id = ANY($1::bigint[]) ORDER BY id",
      [ids.map((id) => id.toString())]
    )

    return result.rows.map((row) => BigInt(row.id))
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    // Clean up test data between tests
    await pool.query("DELETE FROM outbox_dead_letters")
    await pool.query("DELETE FROM outbox_listeners WHERE listener_id LIKE 'test_%'")
    await pool.query(
      "DELETE FROM outbox WHERE id > (SELECT COALESCE(MAX(last_processed_id), 0) FROM outbox_listeners WHERE listener_id = 'broadcast')"
    )
  })

  describe("OutboxRepository.fetchAfterId", () => {
    // Helper to create test event payload
    const testEventPayload = (streamId: string) => ({
      workspaceId: "ws_test",
      streamId,
      event: {
        id: `evt_test_${Date.now()}_${Math.random()}`,
        streamId,
        sequence: 1n,
        eventType: "message_created" as const,
        payload: { messageId: `msg_test_${Date.now()}`, content: "test" },
        actorId: "usr_test",
        actorType: "user" as const,
        createdAt: new Date(),
      },
    })

    test("should fetch events after cursor", async () => {
      await withTestTransaction(pool, async (client) => {
        // Insert some test events
        await OutboxRepository.insert(client, "message:created", testEventPayload("stream_1"))
        const second = await OutboxRepository.insert(client, "message:created", testEventPayload("stream_2"))
        const third = await OutboxRepository.insert(client, "message:created", testEventPayload("stream_3"))

        // Fetch events after the second one
        const events = await OutboxRepository.fetchAfterId(client, second.id)

        // Assert presence/absence rather than length — the test runs under
        // READ COMMITTED, so background workers on the test server can commit
        // unrelated outbox rows in parallel and inflate the count.
        const ids = events.map((e) => e.id)
        expect(ids).toContain(third.id)
        expect(ids).not.toContain(second.id)
        expect(events.find((e) => e.id === third.id)?.eventType).toBe("message:created")
      })
    })

    test("should respect limit parameter", async () => {
      await withTestTransaction(pool, async (client) => {
        // Get baseline to avoid counting old events
        const maxResult = await client.query("SELECT COALESCE(MAX(id), 0) as max_id FROM outbox")
        const baselineId = BigInt(maxResult.rows[0].max_id)

        // Insert many events
        for (let i = 0; i < 10; i++) {
          await OutboxRepository.insert(client, "message:created", testEventPayload(`stream_${i}`))
        }

        const events = await OutboxRepository.fetchAfterId(client, baselineId, 3)

        expect(events.length).toBe(3)
      })
    })

    test("should return empty array when no events after cursor", async () => {
      await withTestTransaction(pool, async (client) => {
        const events = await OutboxRepository.fetchAfterId(client, 999999999n)
        expect(events.length).toBe(0)
      })
    })
  })

  describe("OutboxRepository.insertMany", () => {
    test("should assign ids in the order of the entries", async () => {
      await withTestTransaction(pool, async (client) => {
        const order = Array.from({ length: 20 }, (_, i) => `entry_${i}`)

        const inserted = await BaseOutboxRepository.insertMany(
          client,
          order.map((key) => ({ eventType: "test:ordered", payload: { key } }))
        )
        const stored = await client.query<{ key: string }>(
          "SELECT payload->>'key' AS key FROM outbox WHERE id = ANY($1::bigint[]) ORDER BY id",
          [inserted.map((event) => event.id.toString())]
        )

        expect({
          returned: inserted.map((event) => (event.payload as { key: string }).key),
          byId: stored.rows.map((row) => row.key),
        }).toEqual({ returned: order, byId: order })
      })
    })
  })

  describe("OutboxRepository.getRetentionWatermark", () => {
    test("should return minimum cursor when all listeners exist", async () => {
      await withTestTransaction(pool, async (client) => {
        const listenerA = `test_listener_a_${crypto.randomUUID()}`
        const listenerB = `test_listener_b_${crypto.randomUUID()}`

        await client.query("INSERT INTO outbox_listeners (listener_id, last_processed_id) VALUES ($1, $2), ($3, $4)", [
          listenerA,
          "42",
          listenerB,
          "7",
        ])

        const watermark = await OutboxRepository.getRetentionWatermark(client, [listenerA, listenerB])
        expect(watermark).toBe(7n)
      })
    })

    test("should return null when any listener is missing", async () => {
      await withTestTransaction(pool, async (client) => {
        const existingListener = `test_listener_existing_${crypto.randomUUID()}`
        const missingListener = `test_listener_missing_${crypto.randomUUID()}`

        await client.query("INSERT INTO outbox_listeners (listener_id, last_processed_id) VALUES ($1, $2)", [
          existingListener,
          "100",
        ])

        const watermark = await OutboxRepository.getRetentionWatermark(client, [existingListener, missingListener])
        expect(watermark).toBeNull()
      })
    })
  })

  describe("OutboxRepository.deleteRetainedEvents", () => {
    const testEventPayload = (streamId: string) => ({
      workspaceId: "ws_test",
      streamId,
      event: {
        id: `evt_test_${Date.now()}_${Math.random()}`,
        streamId,
        sequence: 1n,
        eventType: "message_created" as const,
        payload: { messageId: `msg_test_${Date.now()}`, content: "test" },
        actorId: "usr_test",
        actorType: "user" as const,
        createdAt: new Date(),
      },
    })

    test("should delete only rows at or below watermark and older than cutoff", async () => {
      await withTestTransaction(pool, async (client) => {
        // Delete all pre-existing events so ORDER BY id LIMIT picks our test events
        await client.query("DELETE FROM outbox")

        const first = await OutboxRepository.insert(client, "message:created", testEventPayload("stream_1"))
        const second = await OutboxRepository.insert(client, "message:created", testEventPayload("stream_2"))
        const third = await OutboxRepository.insert(client, "message:created", testEventPayload("stream_3"))
        const inserted = [first.id, second.id, third.id]

        const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
        await client.query("UPDATE outbox SET created_at = $1 WHERE id IN ($2, $3, $4)", [
          oldDate,
          first.id.toString(),
          second.id.toString(),
          third.id.toString(),
        ])

        const deleted = await OutboxRepository.deleteRetainedEvents(client, {
          maxEventId: second.id,
          createdBefore: new Date(Date.now() - 24 * 60 * 60 * 1000),
          limit: 100,
        })

        const remainingInsertedIds = await listTrackedOutboxIds(client, inserted)
        const want = {
          deleted: 2,
          remainingEventIds: [third.id],
        }

        expect({
          deleted,
          remainingEventIds: remainingInsertedIds,
        }).toEqual(want)
      })
    })

    test("should respect batch limit", async () => {
      await withTestTransaction(pool, async (client) => {
        // Delete all pre-existing events so ORDER BY id LIMIT picks our test events
        await client.query("DELETE FROM outbox")

        const inserted: bigint[] = []
        for (let i = 0; i < 5; i++) {
          const result = await OutboxRepository.insert(client, "message:created", testEventPayload(`stream_${i}`))
          inserted.push(result.id)
        }

        const oldDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000)
        const placeholders = inserted.map((_, i) => `$${i + 2}`).join(", ")
        await client.query(`UPDATE outbox SET created_at = $1 WHERE id IN (${placeholders})`, [
          oldDate,
          ...inserted.map((id) => id.toString()),
        ])

        const deleted = await OutboxRepository.deleteRetainedEvents(client, {
          maxEventId: inserted[inserted.length - 1],
          createdBefore: new Date(Date.now() - 24 * 60 * 60 * 1000),
          limit: 2,
        })

        const remainingInsertedIds = await listTrackedOutboxIds(client, inserted)
        expect({
          deleted,
          remainingInsertedIds,
        }).toEqual({
          deleted: 2,
          remainingInsertedIds: inserted.slice(2),
        })
      })
    })
  })
})
