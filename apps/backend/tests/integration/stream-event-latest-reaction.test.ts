import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { AuthorTypes } from "@threahq/types"
import { setupTestDatabase } from "./setup"
import { StreamEventRepository } from "../../src/features/streams"
import { eventId, messageId, streamId, userId, workspaceId } from "../../src/lib/id"

describe("StreamEventRepository.findLatestReactionEvent", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function react(
    workspace: string,
    stream: string,
    eventType: "reaction_added" | "reaction_removed",
    payload: { messageId: string; emoji: string; userId: string }
  ) {
    const event = await StreamEventRepository.insert(pool, {
      id: eventId(),
      workspaceId: workspace,
      streamId: stream,
      eventType,
      payload,
      actorId: payload.userId,
      actorType: AuthorTypes.USER,
    })
    return { eventType: event.eventType, sequence: event.sequence }
  }

  test("should return the latest matching reaction event in the workspace, ignoring other users, emoji and messages", async () => {
    const ws = workspaceId()
    const otherWs = workspaceId()
    const stream = streamId()
    const target = { messageId: messageId(), emoji: ":wave:", userId: userId() }

    await react(ws, stream, "reaction_added", target)
    const latest = await react(ws, stream, "reaction_removed", target)
    await react(ws, stream, "reaction_added", { ...target, userId: userId() })
    await react(ws, stream, "reaction_added", { ...target, emoji: ":tada:" })
    await react(ws, stream, "reaction_added", { ...target, messageId: messageId() })
    await StreamEventRepository.allocateSequences(pool, otherWs, stream, { total: 10, broadcast: 0, messages: 0 })
    await react(otherWs, stream, "reaction_added", target)

    const found = await StreamEventRepository.findLatestReactionEvent(pool, ws, stream, target)
    const unreacted = await StreamEventRepository.findLatestReactionEvent(pool, ws, stream, {
      ...target,
      userId: userId(),
    })

    expect({
      found: found && { eventType: found.eventType, sequence: found.sequence },
      unreacted,
    }).toEqual({ found: latest, unreacted: null })
  })
})
