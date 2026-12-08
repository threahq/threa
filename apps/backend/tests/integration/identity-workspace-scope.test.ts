import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { addTestMember, setupTestDatabase, withTransaction } from "./setup"
import { UserRepository, WorkspaceRepository } from "../../src/features/workspaces"
import { userId, workspaceId } from "../../src/lib/id"

describe("UserRepository", () => {
  let pool: Pool
  let wsA: string

  async function seedMember(wid: string) {
    return withTransaction(pool, async (client) => (await addTestMember(client, wid, userId())).id)
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    wsA = workspaceId()
    await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: wsA,
        name: "Identity scope a",
        slug: `identity-scope-a-${wsA}`,
        createdBy: userId(),
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should complete setup once when the setup guard is on", async () => {
    const incomplete = await seedMember(wsA)
    await pool.query(`UPDATE users SET setup_completed = false WHERE id = $1`, [incomplete])

    const first = await UserRepository.update(pool, wsA, incomplete, { setupCompleted: true })
    const second = await UserRepository.update(pool, wsA, incomplete, { setupCompleted: true })

    expect({ first: first?.setupCompleted, second }).toEqual({ first: true, second: null })
  })
})
