import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase } from "./setup"
import { appendToSyncLog, type SyncLogEntryInput } from "../../src/features/sync"

describe("SyncLogRepository", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  // Outbox event ids in the real system come from one global BIGSERIAL; tests
  // reserve unique ids the same way so parallel test files can't collide on
  // the sync_log unique index.
  async function reserveOutboxIds(count: number): Promise<bigint[]> {
    const result = await pool.query<{ id: string }>(
      `SELECT nextval('outbox_id_seq') AS id FROM generate_series(1, $1)`,
      [count]
    )
    return result.rows.map((r) => BigInt(r.id))
  }

  function makeEntry(outboxEventId: bigint, overrides?: Partial<SyncLogEntryInput>): SyncLogEntryInput {
    return {
      outboxEventId,
      eventType: "message:created",
      groups: ["stream:stream_test"],
      payload: { workspaceId: "ws_x", event: { id: `evt_${outboxEventId}` } },
      ...overrides,
    }
  }

  function uniqueWorkspaceId(): string {
    return `ws_test_${crypto.randomUUID().replaceAll("-", "")}`
  }

  async function fetchLog(workspaceId: string) {
    const result = await pool.query<{
      sync_id: string
      outbox_event_id: string
      event_type: string
      groups: string[]
      payload: unknown
    }>(
      `SELECT sync_id, outbox_event_id, event_type, groups, payload FROM sync_log WHERE workspace_id = $1 ORDER BY sync_id`,
      [workspaceId]
    )
    return result.rows
  }

  test("allocates dense sync ids from 1 in input order and round-trips groups + payload", async () => {
    const workspaceId = uniqueWorkspaceId()
    const ids = await reserveOutboxIds(3)
    const sealedPayload = { workspaceId, sealed: { v: 1, ciphertext: "bRq+aGVsbG8=", nonce: "AAAA" } }
    const entries = [
      makeEntry(ids[0]),
      makeEntry(ids[1], { eventType: "stream:activity", groups: ["stream:stream_a", "stream:stream_b"] }),
      makeEntry(ids[2], { eventType: "message:created", payload: sealedPayload }),
    ]

    const assigned = await appendToSyncLog(pool, workspaceId, entries)

    expect([...assigned.entries()]).toEqual([
      [ids[0], { syncId: 1n, groups: ["stream:stream_test"] }],
      [ids[1], { syncId: 2n, groups: ["stream:stream_a", "stream:stream_b"] }],
      [ids[2], { syncId: 3n, groups: ["stream:stream_test"] }],
    ])

    const rows = await fetchLog(workspaceId)
    expect(rows).toEqual([
      expect.objectContaining({
        sync_id: "1",
        outbox_event_id: ids[0].toString(),
        event_type: "message:created",
        groups: ["stream:stream_test"],
      }),
      expect.objectContaining({
        sync_id: "2",
        groups: ["stream:stream_a", "stream:stream_b"],
      }),
      // E2EE passthrough: sealed payloads land in the log untouched
      expect.objectContaining({
        sync_id: "3",
        payload: sealedPayload,
      }),
    ])
  })

  test("is idempotent: re-appending the same events returns the original sync ids without new rows", async () => {
    const workspaceId = uniqueWorkspaceId()
    const ids = await reserveOutboxIds(2)
    const entries = [makeEntry(ids[0]), makeEntry(ids[1])]

    const first = await appendToSyncLog(pool, workspaceId, entries)
    const retry = await appendToSyncLog(pool, workspaceId, entries)

    expect(retry).toEqual(first)
    expect(await fetchLog(workspaceId)).toHaveLength(2)
  })

  test("should return head and retainedFrom 0 when a workspace was never pruned", async () => {
    const emptyWorkspaceId = uniqueWorkspaceId()
    const loggedWorkspaceId = uniqueWorkspaceId()
    await SyncLogRepository.appendForWorkspace(
      pool,
      loggedWorkspaceId,
      (await reserveOutboxIds(2)).map((id) => makeEntry(id))
    )

    expect({
      empty: await SyncLogRepository.getHeadAndRetainedFrom(pool, emptyWorkspaceId),
      logged: await SyncLogRepository.getHeadAndRetainedFrom(pool, loggedWorkspaceId),
    }).toEqual({
      empty: { head: 0n, retainedFrom: 0n },
      logged: { head: 2n, retainedFrom: 0n },
    })
  })

  test("should keep minKeep newest entries and advance retained_from when pruning", async () => {
    const workspaceId = uniqueWorkspaceId()
    await SyncLogRepository.appendForWorkspace(
      pool,
      workspaceId,
      (await reserveOutboxIds(5)).map((id) => makeEntry(id))
    )

    const pruned = await SyncLogRepository.pruneExpiredEntries(pool, {
      cutoff: new Date(Date.now() + 60_000),
      minKeep: 2,
      limit: 100_000,
    })

    expect({
      prunedThrough: pruned.prunedThrough.get(workspaceId),
      remaining: (await fetchLog(workspaceId)).map((row) => row.sync_id),
      floor: await SyncLogRepository.getHeadAndRetainedFrom(pool, workspaceId),
    }).toEqual({
      prunedThrough: 3n,
      remaining: ["4", "5"],
      floor: { head: 5n, retainedFrom: 3n },
    })
  })

  test("concurrent appends to one workspace stay dense and gapless", async () => {
    const workspaceId = uniqueWorkspaceId()
    const batches = 8
    const perBatch = 5
    const ids = await reserveOutboxIds(batches * perBatch)

    const results = await Promise.all(
      Array.from({ length: batches }, (_, b) =>
        appendToSyncLog(
          pool,
          workspaceId,
          ids.slice(b * perBatch, (b + 1) * perBatch).map((id) => makeEntry(id))
        )
      )
    )

    const allAssigned = results
      .flatMap((m) => [...m.values()].map((entry) => entry.syncId))
      .sort((a, b) => (a < b ? -1 : 1))
    expect(allAssigned).toEqual(Array.from({ length: batches * perBatch }, (_, i) => BigInt(i + 1)))

    const rows = await fetchLog(workspaceId)
    expect(rows.map((r) => r.sync_id)).toEqual(Array.from({ length: batches * perBatch }, (_, i) => String(i + 1)))
  })
})
