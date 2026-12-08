import { describe, expect, test } from "bun:test"
import { enqueuedBackfillNames, listBackfillNames } from "@threahq/backend-common"
import { openStreamGate, registerMemoryBackfills, StubEmbeddingService } from "@threahq/memory"
import { MEMORY_SERVICE_MIGRATION_DIRS } from "./db/migrations"

const BUILT_BY_BASELINE = ["memo-search-config", "memo-source-span", "conversation-embeddings"]

describe("registerMemoryBackfills", () => {
  test("should register exactly the backfills the memory service's migrations enqueue", () => {
    registerMemoryBackfills({ embeddingService: new StubEmbeddingService(), streams: openStreamGate })

    const enqueued = [...enqueuedBackfillNames(MEMORY_SERVICE_MIGRATION_DIRS)]
    expect(listBackfillNames().sort()).toEqual([...enqueued, ...BUILT_BY_BASELINE].sort())
  })
})
