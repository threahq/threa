import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import {
  runMigrations,
  sql,
  streamId as mintStreamId,
  userId as mintUserId,
  withTransaction,
  workspaceId as mintWorkspaceId,
} from "@threahq/backend-common"
import { openMemoryHost, type WritePrincipal } from "@threahq/memory"
import { MEMORY_SERVICE_MIGRATION_DIRS } from "../../src/db/migrations"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import { createTestDatabase } from "../database"

describe("standalone host: memo write authority", () => {
  let db: TestDatabase
  const workspaceId = mintWorkspaceId()
  const member = mintUserId()
  const outsider = mintUserId()
  const publicChannel = mintStreamId()
  const privateChannel = mintStreamId()
  const privateThread = mintStreamId()

  const assertWritable = (streamId: string, principal: WritePrincipal) =>
    withTransaction(db.pool, (tx) => openMemoryHost.writes.assertWritable(tx, { workspaceId, streamId, principal }))

  beforeAll(async () => {
    db = await createTestDatabase("host")
    await runMigrations(db.pool, MEMORY_SERVICE_MIGRATION_DIRS)
    await db.pool.query(sql`
      INSERT INTO streams (id, workspace_id, type, root_stream_id, parent_stream_id, visibility, created_by)
      VALUES
        (${publicChannel}, ${workspaceId}, 'channel', NULL, NULL, 'public', ${member}),
        (${privateChannel}, ${workspaceId}, 'channel', NULL, NULL, 'private', ${member}),
        (${privateThread}, ${workspaceId}, 'thread', ${privateChannel}, ${privateChannel}, 'private', ${member})
    `)
    await db.pool.query(sql`
      INSERT INTO stream_members (workspace_id, stream_id, member_id) VALUES (${workspaceId}, ${privateChannel}, ${member})
    `)
  })

  afterAll(async () => {
    await db?.cleanup()
  })

  test("a member writes into a private channel and a thread under it", async () => {
    await assertWritable(privateChannel, { kind: "user", userId: member })
    await assertWritable(privateThread, { kind: "user", userId: member })
  })

  test("a non-member is refused a private channel and its thread as not found", async () => {
    const notFound = { status: 404, code: "STREAM_NOT_FOUND" }
    await expect(assertWritable(privateChannel, { kind: "user", userId: outsider })).rejects.toMatchObject(notFound)
    await expect(assertWritable(privateThread, { kind: "user", userId: outsider })).rejects.toMatchObject(notFound)
  })

  test("any workspace user writes into a public channel", async () => {
    await assertWritable(publicChannel, { kind: "user", userId: outsider })
  })

  test("a bot is refused, since the standalone host has no bots", async () => {
    await expect(assertWritable(publicChannel, { kind: "bot", botId: "bot_synthetic" })).rejects.toMatchObject({
      status: 404,
      code: "STREAM_NOT_FOUND",
    })
  })
})
