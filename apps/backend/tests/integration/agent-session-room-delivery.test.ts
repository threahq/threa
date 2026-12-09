import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import type { Socket } from "socket.io-client"
import { failSessionWithLifecycle, withCompanionSession } from "../../src/features/agents"
import { getTestIo } from "../setup"
import { createTestServerPool } from "./setup"
import {
  TestClient,
  connectSocket,
  createChannel,
  createSocket,
  createWorkspace,
  joinAck,
  loginAs,
  sendMessage,
} from "../client"

const testRunId = Math.random().toString(36).slice(2, 8)

function nextPayload(socket: Socket, eventType: string): Promise<unknown> {
  return new Promise((resolve) => socket.once(eventType, resolve))
}

async function setup(label: string) {
  const owner = new TestClient()
  await loginAs(owner, `session-room-${label}-${testRunId}@test.com`, "Session Room Owner")
  const workspace = await createWorkspace(owner, `Session room ${label}`)
  const channel = await createChannel(owner, workspace.id, `session-room-${label}-${testRunId}`, "private")
  const trigger = await sendMessage(owner, workspace.id, channel.id, "summon")
  const socket = createSocket(owner)
  await connectSocket(socket)
  return { workspaceId: workspace.id, streamId: channel.id, triggerMessageId: trigger.id, socket }
}

describe("agent session terminal events reach the session room through the outbox", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })
  afterAll(async () => {
    await pool.end()
  })

  test("should deliver agent_session:completed to a trace dialog that holds only the session room", async () => {
    const { workspaceId, streamId, triggerMessageId, socket } = await setup("completed")
    try {
      let completed: Promise<unknown> | undefined
      const result = await withCompanionSession(
        {
          pool,
          triggerMessageId,
          streamId,
          personaId: `persona_room_${testRunId}`,
          personaName: "Ariadne",
          workspaceId,
          serverId: "session-room-test",
          initialSequence: 0n,
        },
        async (session) => {
          expect(await joinAck(socket, `ws:${workspaceId}:agent_session:${session.id}`)).toEqual({ ok: true })
          completed = nextPayload(socket, "agent_session:completed")
          return { messagesSent: 0, sentMessageIds: [], lastSeenSequence: 0n }
        }
      )

      expect(result.status).toBe("completed")
      expect(await completed).toMatchObject({
        workspaceId,
        streamId,
        event: { eventType: "agent_session:completed", payload: { sessionId: result.sessionId } },
      })
    } finally {
      socket.disconnect()
    }
  })

  test("should deliver agent_session:failed to a trace dialog that holds only the session room", async () => {
    const { workspaceId, streamId, triggerMessageId, socket } = await setup("failed")
    try {
      const sessionId = `agsess_room_${testRunId}`
      const personaId = `persona_room_${testRunId}`
      await pool.query(
        `INSERT INTO agent_sessions (id, workspace_id, stream_id, persona_id, trigger_message_id, status)
         VALUES ($1, $2, $3, $4, $5, 'running')`,
        [sessionId, workspaceId, streamId, personaId, triggerMessageId]
      )
      expect(await joinAck(socket, `ws:${workspaceId}:agent_session:${sessionId}`)).toEqual({ ok: true })
      const failed = nextPayload(socket, "agent_session:failed")

      const won = await failSessionWithLifecycle(
        pool,
        getTestIo(),
        { id: sessionId, workspaceId, streamId, personaId, triggerMessageId },
        "provider exploded"
      )

      expect(won).toBe(true)
      expect(await failed).toMatchObject({
        workspaceId,
        streamId,
        event: { eventType: "agent_session:failed", payload: { sessionId, error: "provider exploded" } },
      })
    } finally {
      socket.disconnect()
    }
  })
})
