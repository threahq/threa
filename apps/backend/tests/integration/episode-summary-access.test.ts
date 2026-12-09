import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { AgentStepTypes, AgentSessionStatuses, type AgentSessionStatus } from "@threahq/types"
import { AgentSessionRepository } from "../../src/features/agents"
import { loadEpisodeSummaryPromptBlock } from "../../src/features/agents/companion/episode-summaries"
import { messageId, personaId, sessionId, stepId, streamId, workspaceId } from "../../src/lib/id"
import { setupTestDatabase } from "./setup"

describe("episode summaries: source stream access", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  /**
   * A stream with three summarized sessions: one cited a shared channel, one a private one, one researched
   * nothing. Decoys that must never be injected: another stream's, another persona's, a running session's.
   */
  async function seedSessions() {
    const ids = {
      workspaceId: workspaceId(),
      streamId: streamId(),
      personaId: personaId(),
      shared: streamId(),
      private: streamId(),
    }
    await seedSession(ids, "Answered from the shared channel.", [[ids.shared]])
    await seedSession(ids, "Answered from the private channel.", [[ids.shared], [ids.private]])
    await seedSession(ids, "Answered without research.", [])
    await seedSession({ ...ids, streamId: streamId() }, "Another stream's session.", [])
    await seedSession({ ...ids, personaId: personaId() }, "Another persona's session.", [])
    await seedSession(ids, "A session still running.", [], AgentSessionStatuses.RUNNING)
    return ids
  }

  async function seedSession(
    ids: { workspaceId: string; streamId: string; personaId: string },
    summary: string,
    digestSourceStreamIds: string[][],
    status: AgentSessionStatus = AgentSessionStatuses.COMPLETED
  ) {
    const id = sessionId()
    await AgentSessionRepository.insert(pool, {
      workspaceId: ids.workspaceId,
      id,
      streamId: ids.streamId,
      personaId: ids.personaId,
      triggerMessageId: messageId(),
      status,
    })
    for (const [stepNumber, sourceStreamIds] of digestSourceStreamIds.entries()) {
      await AgentSessionRepository.upsertStep(pool, ids.workspaceId, {
        id: stepId(),
        sessionId: id,
        stepNumber,
        stepType: AgentStepTypes.TURN_DIGEST,
        content: { findings: "searched the workspace", toolsCalled: ["search"], sources: [], sourceStreamIds },
        startedAt: new Date(),
      })
    }
    await AgentSessionRepository.setEpisodeSummary(pool, ids.workspaceId, id, summary)
  }

  async function injectedSummaries(
    ids: { workspaceId: string; streamId: string; personaId: string },
    accessibleStreamIds: Set<string> | null
  ): Promise<string[]> {
    const block = await loadEpisodeSummaryPromptBlock(pool, { ...ids, accessibleStreamIds, memoAudienceBrowses: true })
    return (block.text ?? "")
      .split("\n")
      .filter((line) => line.startsWith("- ["))
      .map((line) => line.replace(/^- \[[^\]]+\] /, ""))
  }

  test("a summary whose session cited a stream the viewer can't read is left out", async () => {
    const ids = await seedSessions()

    expect(await injectedSummaries(ids, new Set([ids.streamId, ids.shared]))).toEqual([
      "Answered from the shared channel.",
      "Answered without research.",
    ])
  })

  test("a turn with no invoking user sees only summaries that cite no streams", async () => {
    const ids = await seedSessions()

    expect(await injectedSummaries(ids, null)).toEqual(["Answered without research."])
  })
})
