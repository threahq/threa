import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { withTransaction, addTestMember, setupTestDatabase } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { DraftsService } from "../../src/features/drafts/service"
import { DraftsRepository } from "../../src/features/drafts/repository"
import { userId, workspaceId, draftId } from "../../src/lib/id"
import type { JSONContent } from "@threahq/types"

describe("aside draft scopes", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let service: DraftsService

  const ASIDE_SCOPE = "aside:stream_01ASIDE:draft_01ONE"

  beforeAll(async () => {
    pool = await setupTestDatabase()
    testUserId = userId()
    testWorkspaceId = workspaceId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "Aside Draft Workspace",
        slug: `aside-draft-ws-${testWorkspaceId}`,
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
      scope: ASIDE_SCOPE,
      rootStreamId: null,
      expectedVersion: 0,
      writeId: `write_${id}_1`,
      priorWriteIds: [],
      clientUpdatedAt: new Date("2026-08-22T10:00:00.000Z"),
      stashedAt: null,
      contentJson: { type: "doc", content: [{ type: "paragraph" }] } as JSONContent,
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

  test("CAS-guards an aside draft like any other: a stale base version splits instead of clobbering", async () => {
    const id = draftId()
    const created = await service.upsert(upsertParams(id))

    const updated = await service.upsert(
      upsertParams(id, {
        expectedVersion: created.draft.version,
        writeId: `write_${id}_2`,
        contentMarkdown: "second pass",
      })
    )
    expect({ split: updated.split, version: updated.draft.version, body: updated.draft.contentMarkdown }).toEqual({
      split: false,
      version: 2,
      body: "second pass",
    })

    const stale = await service.upsert(
      upsertParams(id, {
        expectedVersion: created.draft.version,
        writeId: `write_${id}_3`,
        contentMarkdown: "from the other device",
      })
    )
    expect(stale.split).toBe(true)
    expect(stale.draft.id).not.toBe(id)

    const original = await DraftsRepository.findByIdForUpdate(pool, testWorkspaceId, testUserId, id)
    expect(original?.contentMarkdown).toBe("second pass")
  })

  describe("listByScopePrefix — what the aside's agent reads", () => {
    test("returns this aside's live drafts newest-first, and no one else's", async () => {
      const asideId = "stream_01LISTASIDE"
      const otherAsideId = "stream_01LISTOTHER"
      const strangerId = userId()
      await withTransaction(pool, async (client) => {
        await addTestMember(client, testWorkspaceId, strangerId)
      })

      const older = draftId()
      const newer = draftId()
      const deleted = draftId()
      await service.upsert(
        upsertParams(older, {
          scope: `aside:${asideId}:${older}`,
          contentMarkdown: "older body",
          clientUpdatedAt: new Date("2026-08-24T07:00:00.000Z"),
        })
      )
      await service.upsert(
        upsertParams(newer, {
          scope: `aside:${asideId}:${newer}`,
          contentMarkdown: "newer body",
          clientUpdatedAt: new Date("2026-08-24T07:05:00.000Z"),
        })
      )
      await service.upsert(
        upsertParams(deleted, { scope: `aside:${asideId}:${deleted}`, contentMarkdown: "discarded body" })
      )
      await DraftsRepository.softDelete(pool, testWorkspaceId, testUserId, deleted)
      const neighbour = draftId()
      await service.upsert(
        upsertParams(neighbour, { scope: `aside:${otherAsideId}:${neighbour}`, contentMarkdown: "other aside" })
      )
      const strangers = draftId()
      await service.upsert(
        upsertParams(strangers, {
          userId: strangerId,
          scope: `aside:${asideId}:${strangers}`,
          contentMarkdown: "not yours",
        })
      )

      const rows = await DraftsRepository.listByScopePrefix(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        scopePrefix: `aside:${asideId}:`,
        limit: 10,
      })

      expect(rows.map((row) => row.contentMarkdown)).toEqual(["newer body", "older body"])
    })

    test("matches the prefix literally — an id's underscore is not a wildcard", async () => {
      const decoy = draftId()
      await service.upsert(
        upsertParams(decoy, { scope: "aside:streamX01WILDCARD:" + decoy, contentMarkdown: "decoy body" })
      )

      const rows = await DraftsRepository.listByScopePrefix(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        scopePrefix: "aside:stream_01WILDCARD:",
        limit: 10,
      })

      expect(rows).toEqual([])
    })
  })
})
