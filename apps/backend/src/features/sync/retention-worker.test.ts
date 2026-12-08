import { afterEach, describe, expect, it, spyOn, mock } from "bun:test"
import type { Pool } from "pg"
import { SyncLogRetentionWorker } from "./retention-worker"
import { SyncLogRepository } from "./repository"

const pool = {} as Pool

describe("SyncLogRetentionWorker.pruneOnce", () => {
  afterEach(() => {
    mock.restore()
  })

  it("pages bounded batches until a short batch drains the eligible window", async () => {
    // First batch fills the limit (more may remain), second drains it.
    const prune = spyOn(SyncLogRepository, "pruneExpiredEntries")
      .mockResolvedValueOnce({ prunedThrough: new Map([["ws_a", 100n]]), deletedCount: 2 })
      .mockResolvedValueOnce({
        prunedThrough: new Map([
          ["ws_a", 150n],
          ["ws_b", 40n],
        ]),
        deletedCount: 1,
      })

    const worker = new SyncLogRetentionWorker({ pool }, { batchSize: 2, minKeep: 10, retentionMs: 1000 })
    await worker.pruneOnce()

    // Paged twice: the first full batch continued, the short second stopped.
    expect(prune).toHaveBeenCalledTimes(2)
    expect(prune.mock.calls[0][1]).toMatchObject({ minKeep: 10, limit: 2 })
    expect(prune.mock.calls[0][1].cutoff).toBeInstanceOf(Date)
  })

  it("should keep defaults when constructed with undefined overrides", async () => {
    const prune = spyOn(SyncLogRepository, "pruneExpiredEntries").mockResolvedValue({
      prunedThrough: new Map(),
      deletedCount: 0,
    })

    const before = Date.now()
    const worker = new SyncLogRetentionWorker(
      { pool },
      { intervalMs: undefined, retentionMs: undefined, minKeep: undefined, batchSize: undefined }
    )
    await worker.pruneOnce()

    const { cutoff, ...bounds } = prune.mock.calls[0][1]
    expect({ bounds, cutoffAgeIsThirtyDays: before - cutoff.getTime() >= 2_592_000_000 }).toEqual({
      bounds: { minKeep: 2_000, limit: 5_000 },
      cutoffAgeIsThirtyDays: true,
    })
  })

  it("survives a failing prune query without throwing", async () => {
    spyOn(SyncLogRepository, "pruneExpiredEntries").mockRejectedValue(new Error("db down"))

    const worker = new SyncLogRetentionWorker({ pool }, { batchSize: 5 })
    await expect(worker.pruneOnce()).resolves.toBeUndefined()
  })
})
