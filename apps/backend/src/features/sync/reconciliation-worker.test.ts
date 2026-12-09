import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import type { Server } from "socket.io"
import { SyncLogReconciliationWorker } from "./reconciliation-worker"
import { SyncLogRepository } from "./repository"

describe("SyncLogReconciliationWorker", () => {
  afterEach(() => {
    mock.restore()
  })

  it("should keep defaults when constructed with undefined overrides", async () => {
    spyOn(SyncLogRepository, "getSweptUntil").mockResolvedValue(new Date(0))
    const getFrozenCutoff = spyOn(SyncLogRepository, "getFrozenCutoff").mockResolvedValue(new Date(1000))
    const listUnsequenced = spyOn(SyncLogRepository, "listUnsequencedOutboxEvents").mockResolvedValue([])
    spyOn(SyncLogRepository, "advanceSweptUntil").mockResolvedValue(undefined)

    const worker = new SyncLogReconciliationWorker(
      { pool: {} as Pool, io: {} as Server },
      { intervalMs: undefined, delayMs: undefined, batchSize: undefined, maxBatchesPerRun: undefined }
    )
    await worker.sweepOnce()

    expect({
      delayMs: getFrozenCutoff.mock.calls[0]?.[1],
      limit: listUnsequenced.mock.calls[0]?.[1].limit,
    }).toEqual({ delayMs: 15_000, limit: 500 })
  })
})
