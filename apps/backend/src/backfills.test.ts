import { describe, expect, test } from "bun:test"
import { enqueuedBackfillNames, listBackfillNames } from "@threahq/backend-common"
import { openStreamGate, StubEmbeddingService } from "@threahq/memory"
import { registerThreaBackfills } from "./backfills"
import { THREA_MIGRATION_DIRS } from "./db/migrations"
import type { LinkFaviconService } from "./features/link-previews"
import type { WorkspaceIntegrationService } from "./features/workspace-integrations"

const RETIRED_BACKFILLS = new Set<string>()

describe("registerThreaBackfills", () => {
  test("should register exactly the backfills Threa's migrations enqueue", () => {
    registerThreaBackfills({
      embeddingService: new StubEmbeddingService(),
      streams: openStreamGate,
      workspaceIntegrationService: {} as WorkspaceIntegrationService,
      linkFaviconService: {} as LinkFaviconService,
    })

    const enqueued = [...enqueuedBackfillNames(THREA_MIGRATION_DIRS)].filter((name) => !RETIRED_BACKFILLS.has(name))
    expect(listBackfillNames().sort()).toEqual(enqueued.sort())
  })
})
