import { describe, expect, test } from "bun:test"
import { getBackfill } from "@threahq/backend-common"
import { openStreamGate, StubEmbeddingService } from "@threahq/memory"
import { registerThreaBackfills } from "./backfills"
import type { LinkFaviconService } from "./features/link-previews"
import type { WorkspaceIntegrationService } from "./features/workspace-integrations"

describe("registerThreaBackfills", () => {
  test("registers every memory backfill and Threa's memo backfills under their queued names", () => {
    registerThreaBackfills({
      embeddingService: new StubEmbeddingService(),
      streams: openStreamGate,
      workspaceIntegrationService: {} as WorkspaceIntegrationService,
      linkFaviconService: {} as LinkFaviconService,
    })

    const names = [
      "memo-search-config",
      "memo-deleted-sources",
      "memo-source-span",
      "conversation-embeddings",
      "message-search-config",
      "message-embeddings-context",
    ]
    expect(Object.fromEntries(names.map((name) => [name, getBackfill(name)?.name]))).toEqual(
      Object.fromEntries(names.map((name) => [name, name]))
    )
  })
})
