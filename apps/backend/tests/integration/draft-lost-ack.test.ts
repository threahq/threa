import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember, setupTestDatabase } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { DraftsService } from "../../src/features/drafts/service"
import { userId, workspaceId, draftId } from "../../src/lib/id"
import type { JSONContent } from "@threahq/types"

describe("draft lost-ack retries", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let service: DraftsService

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testUserId = userId()
    testWorkspaceId = workspaceId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Draft Lost Ack Workspace",
        slug: `draft-lost-ack-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      testUserId = (await addTestMember(client, testWorkspaceId, testUserId)).id
    })
    service = new DraftsService({ pool })
  })

  afterAll(async () => {
    await pool.end()
  })

  type ServiceUpsertParams = Parameters<DraftsService["upsert"]>[0]

  function upsertParams(id: string, overrides: Partial<ServiceUpsertParams> = {}): ServiceUpsertParams {
    return {
      workspaceId: testWorkspaceId,
      userId: testUserId,
      id,
      scope: "stream:stream_lost_ack",
      rootStreamId: null,
      expectedVersion: 0,
      writeId: `write_${id}_1`,
      priorWriteIds: [],
      clientUpdatedAt: new Date("2026-08-06T10:00:00.000Z"),
      stashedAt: null,
      contentJson: { type: "doc", content: [] } as JSONContent,
      contentMarkdown: "body",
      attachmentIds: [],
      command: null,
      contextRefs: null,
      ciphertext: null,
      envelope: null,
      e2eVersion: null,
      ...overrides,
    }
  }

  async function liveDraftIds(): Promise<string[]> {
    const result = await pool.query<{ id: string }>(
      `SELECT id FROM drafts WHERE workspace_id = $1 AND user_id = $2 AND deleted_at IS NULL AND scope = $3`,
      [testWorkspaceId, testUserId, "stream:stream_lost_ack"]
    )
    return result.rows.map((row) => row.id)
  }

  test("should drop a lost-ack retry against a resolved tombstone when it repeats the tombstone's last write", async () => {
    const id = draftId()
    const created = await service.upsert(upsertParams(id))
    await service.resolve({
      workspaceId: testWorkspaceId,
      userId: testUserId,
      id,
      expectedVersion: created.draft.version,
    })

    const retry = await service.upsert(upsertParams(id))

    expect({ split: retry.split, draftId: retry.draft.id, live: await liveDraftIds() }).toEqual({
      split: false,
      draftId: id,
      live: [],
    })
  })

  test("should apply the incoming content when a lost-ack retry matches by lineage", async () => {
    const id = draftId()
    await service.upsert(upsertParams(id))

    const retry = await service.upsert(
      upsertParams(id, {
        writeId: `write_${id}_2`,
        priorWriteIds: [`write_${id}_1`],
        contentMarkdown: "newer body typed before the drain",
      })
    )

    expect({
      split: retry.split,
      draftId: retry.draft.id,
      contentMarkdown: retry.draft.contentMarkdown,
      lastClientWriteId: retry.draft.lastClientWriteId,
    }).toEqual({
      split: false,
      draftId: id,
      contentMarkdown: "newer body typed before the drain",
      lastClientWriteId: `write_${id}_2`,
    })
  })
})
