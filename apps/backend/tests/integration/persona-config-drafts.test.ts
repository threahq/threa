import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase } from "./setup"
import { PersonaConfigDraftRepository } from "../../src/features/agents/persona-config-draft-repository"
import { streamId, userId, workspaceId } from "../../src/lib/id"

describe("PersonaConfigDraftRepository", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should keep test_stream_id when upsert re-saves and keep patch when bindTestStream runs after a save", async () => {
    const owner = { workspaceId: workspaceId(), agentId: "persona_system_ariadne", createdBy: userId() }
    const testStreamId = streamId()

    await PersonaConfigDraftRepository.bindTestStream(pool, { ...owner, testStreamId })
    await PersonaConfigDraftRepository.upsert(pool, { ...owner, patch: { systemPrompt: "first" } })
    const afterResave = await PersonaConfigDraftRepository.findByOwner(
      pool,
      owner.workspaceId,
      owner.agentId,
      owner.createdBy
    )
    await PersonaConfigDraftRepository.bindTestStream(pool, { ...owner, testStreamId })
    const afterRebind = await PersonaConfigDraftRepository.findByOwner(
      pool,
      owner.workspaceId,
      owner.agentId,
      owner.createdBy
    )

    expect({
      afterResave: { patch: afterResave?.patch, testStreamId: afterResave?.testStreamId },
      afterRebind: { patch: afterRebind?.patch, testStreamId: afterRebind?.testStreamId },
    }).toEqual({
      afterResave: { patch: { systemPrompt: "first" }, testStreamId },
      afterRebind: { patch: { systemPrompt: "first" }, testStreamId },
    })
  })
})
