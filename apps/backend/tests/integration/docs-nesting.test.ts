import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { DocErrorCodes, StreamErrorCodes } from "@threahq/types"
import { StreamService, checkStreamAccess } from "../../src/features/streams"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { userId, workspaceId } from "../../src/lib/id"
import { addTestMember, refusal, setupIsolatedTestDatabase, withTransaction } from "./setup"

let pool: Pool
let cleanup: () => Promise<void>
let streams: StreamService
let wsId: string
let owner: string
let member: string
let outsider: string

beforeAll(async () => {
  const db = await setupIsolatedTestDatabase("docs-nesting")
  pool = db.pool
  cleanup = db.cleanup
  streams = new StreamService(pool)
  wsId = workspaceId()
  await withTransaction(pool, async (client) => {
    owner = (await addTestMember(client, wsId, userId())).id
    member = (await addTestMember(client, wsId, userId())).id
    outsider = (await addTestMember(client, wsId, userId())).id
    await WorkspaceRepository.insert(client, {
      id: wsId,
      name: "Docs Nesting Test Workspace",
      slug: `docs-nesting-${wsId.toLowerCase()}`,
      createdBy: owner,
    })
  })
})

afterAll(async () => cleanup())

function createHostedDoc(parentStreamId: string, createdBy = owner) {
  return streams.create({ workspaceId: wsId, type: "doc", parentStreamId, createdBy })
}

describe("nested docs", () => {
  test("should create under a standalone doc and inherit its root access for read and write", async () => {
    const root = await streams.create({ workspaceId: wsId, type: "doc", createdBy: owner })
    const child = await createHostedDoc(root.id)
    const grandchild = await createHostedDoc(child.id)

    expect({
      child: { parent: child.parentStreamId, root: child.rootStreamId, visibility: child.visibility },
      grandchild: { parent: grandchild.parentStreamId, root: grandchild.rootStreamId },
      memberCanRead: (await checkStreamAccess(pool, grandchild.id, wsId, member))?.id ?? null,
      outsiderCanRead: (await checkStreamAccess(pool, grandchild.id, wsId, outsider))?.id ?? null,
    }).toEqual({
      child: { parent: root.id, root: root.id, visibility: "private" },
      grandchild: { parent: child.id, root: root.id },
      memberCanRead: null,
      outsiderCanRead: null,
    })
  })

  test("should refuse a nested doc below an archived doc ancestor without inserting it", async () => {
    const parent = await streams.create({ workspaceId: wsId, type: "doc", createdBy: owner })
    const child = await createHostedDoc(parent.id)
    await streams.archiveStream(parent.id, wsId, owner)
    const childrenBefore = await pool.query<{ id: string }>(
      "SELECT id FROM streams WHERE workspace_id = $1 AND parent_stream_id = $2 AND type = 'doc' ORDER BY id",
      [wsId, child.id]
    )
    const refusalResult = await refusal(createHostedDoc(child.id))
    const childrenAfter = await pool.query<{ id: string }>(
      "SELECT id FROM streams WHERE workspace_id = $1 AND parent_stream_id = $2 AND type = 'doc' ORDER BY id",
      [wsId, child.id]
    )

    expect({
      refusal: refusalResult,
      childParent: (await streams.getStreamById(wsId, child.id))?.parentStreamId,
      childrenBefore: childrenBefore.rows,
      childrenAfter: childrenAfter.rows,
    }).toEqual({
      refusal: { status: 403, code: StreamErrorCodes.READ_ONLY },
      childParent: parent.id,
      childrenBefore: [],
      childrenAfter: [],
    })
  })

  test("should refuse self and deep-descendant moves without changing placement or events", async () => {
    const root = await streams.create({ workspaceId: wsId, type: "doc", createdBy: owner })
    const child = await createHostedDoc(root.id)
    const grandchild = await createHostedDoc(child.id)
    const placement = () =>
      Promise.all(
        [root, child, grandchild].map(async (stream) => {
          const current = await streams.getStreamById(wsId, stream.id)
          return { id: current?.id, parentStreamId: current?.parentStreamId, rootStreamId: current?.rootStreamId }
        })
      )

    const originalPlacement = await placement()
    const originalEvents = await pool.query<{ count: string }>(
      `SELECT count(*) FROM stream_events WHERE workspace_id = $1 AND event_type = 'doc:moved'`,
      [wsId]
    )
    const self = await refusal(
      streams.moveDoc({
        workspaceId: wsId,
        docId: root.id,
        fromStreamId: null,
        toStreamId: root.id,
        principal: { kind: "user", userId: owner },
        isWorkspaceAdmin: false,
      })
    )
    const descendant = await refusal(
      streams.moveDoc({
        workspaceId: wsId,
        docId: root.id,
        fromStreamId: null,
        toStreamId: grandchild.id,
        principal: { kind: "user", userId: owner },
        isWorkspaceAdmin: false,
      })
    )
    const previewDescendant = await refusal(
      streams.previewDocMove({ workspaceId: wsId, docId: root.id, toStreamId: grandchild.id, userId: owner })
    )
    const finalEvents = await pool.query<{ count: string }>(
      `SELECT count(*) FROM stream_events WHERE workspace_id = $1 AND event_type = 'doc:moved'`,
      [wsId]
    )

    expect({
      self,
      descendant,
      previewDescendant,
      placement: await placement(),
      eventCount: finalEvents.rows[0]?.count,
    }).toEqual({
      self: { status: 400, code: DocErrorCodes.MOVE_CYCLE },
      descendant: { status: 400, code: DocErrorCodes.MOVE_CYCLE },
      previewDescendant: { status: 400, code: DocErrorCodes.MOVE_CYCLE },
      placement: originalPlacement,
      eventCount: originalEvents.rows[0]?.count,
    })
  })

  test("should settle reciprocal root-doc moves with one placement and one cycle refusal", async () => {
    const left = await streams.create({ workspaceId: wsId, type: "doc", createdBy: owner })
    const right = await streams.create({ workspaceId: wsId, type: "doc", createdBy: owner })
    const move = (docId: string, toStreamId: string) =>
      streams.moveDoc({
        workspaceId: wsId,
        docId,
        fromStreamId: null,
        toStreamId,
        principal: { kind: "user", userId: owner },
        isWorkspaceAdmin: false,
      })

    const results = await Promise.all([refusal(move(left.id, right.id)), refusal(move(right.id, left.id))])
    const [leftAfter, rightAfter] = await Promise.all([
      streams.getStreamById(wsId, left.id),
      streams.getStreamById(wsId, right.id),
    ])
    const winnerIsAcyclic = !(leftAfter?.parentStreamId === right.id && rightAfter?.parentStreamId === left.id)
    const rootsMatchWinner =
      (leftAfter?.parentStreamId === right.id &&
        leftAfter.rootStreamId === right.id &&
        rightAfter?.rootStreamId === null) ||
      (rightAfter?.parentStreamId === left.id &&
        rightAfter.rootStreamId === left.id &&
        leftAfter?.rootStreamId === null)

    expect({
      failures: results.filter((result) => result !== null),
      winnerIsAcyclic,
      rootsMatchWinner,
    }).toEqual({
      failures: [{ status: 400, code: DocErrorCodes.MOVE_CYCLE }],
      winnerIsAcyclic: true,
      rootsMatchWinner: true,
    })
  })
})
