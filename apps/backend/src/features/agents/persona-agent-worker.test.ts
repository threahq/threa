import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Pool } from "pg"
import { JobQueues, type ThreaQueueManager, type PersonaAgentJobData } from "../../lib/queue"
import { StreamEventRepository } from "../streams"
import { createPersonaAgentWorker, type PersonaAgentLike } from "./persona-agent-worker"
import type { PersonaAgentResult } from "./persona-agent"

function makeCompletedAgent(result: Partial<PersonaAgentResult>): PersonaAgentLike {
  return {
    run: async () =>
      ({
        sessionId: "session_1",
        messagesSent: 1,
        sentMessageIds: ["msg_agent_1"],
        status: "completed",
        lastSeenSequence: 10n,
        streamId: "stream_1",
        personaId: "persona_ariadne",
        ...result,
      }) satisfies PersonaAgentResult,
  }
}

describe("createPersonaAgentWorker", () => {
  it("delegates deterministic authority failure to the agent session lifecycle", async () => {
    const run = mock(async () => ({
      sessionId: "session_denied",
      messagesSent: 0,
      sentMessageIds: [],
      status: "failed" as const,
      retryable: false,
    }))
    const worker = createPersonaAgentWorker({
      agent: { run },
      serverId: "srv_1",
      pool: {} as Pool,
      jobQueue: {} as ThreaQueueManager,
    })

    await expect(
      worker({
        id: "job_denied",
        name: "persona.agent",
        data: {
          workspaceId: "ws_1",
          streamId: "stream_1",
          messageId: "msg_1",
          personaId: "persona_ariadne",
          triggeredBy: "usr_initiator",
        },
      })
    ).resolves.toBeUndefined()

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ initiatingUserId: "usr_initiator" }))
  })

  describe("failed sessions", () => {
    const failedData: PersonaAgentJobData = {
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
      personaId: "persona_ariadne",
      triggeredBy: "user",
    }

    function makeFailedWorker(result: Partial<PersonaAgentResult>) {
      return createPersonaAgentWorker({
        agent: {
          run: async () =>
            ({
              sessionId: "session_1",
              messagesSent: 0,
              sentMessageIds: [],
              status: "failed",
              ...result,
            }) satisfies PersonaAgentResult,
        },
        serverId: "srv_1",
        pool: {} as Pool,
        jobQueue: {} as ThreaQueueManager,
      })
    }

    it("does not re-throw when the provider said the failure is not retryable", async () => {
      const worker = makeFailedWorker({ retryable: false })

      expect(await worker({ id: "job_6", name: "persona.agent", data: failedData })).toBeUndefined()
    })

    it("re-throws a retryable failure so the queue retries", async () => {
      const worker = makeFailedWorker({ retryable: true })

      await expect(worker({ id: "job_7", name: "persona.agent", data: failedData })).rejects.toThrow(
        "Persona agent failed for session session_1"
      )
    })
  })

  describe("episode-summary enqueue on completion (roadmap 3.1)", () => {
    afterEach(() => mock.restore())

    const baseData: PersonaAgentJobData = {
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
      personaId: "persona_ariadne",
      triggeredBy: "user",
    }

    it("enqueues an episode-summary job when a completed session replied", async () => {
      // No unseen messages, so the follow-up nudge stays out of the way.
      const unseen = spyOn(StreamEventRepository, "getLatestUnseenUserMessage").mockResolvedValue(null)
      const send = mock((_q: unknown, _d: unknown) => Promise.resolve("queue_1"))
      const worker = createPersonaAgentWorker({
        agent: makeCompletedAgent({ messagesSent: 2 }),
        serverId: "srv_1",
        pool: {} as Pool,
        jobQueue: { send } as unknown as ThreaQueueManager,
      })

      await worker({ id: "job_3", name: "persona.agent", data: baseData })

      expect(unseen.mock.calls[0]!.slice(1, 3)).toEqual(["ws_1", "stream_1"])
      expect(send).toHaveBeenCalledWith(JobQueues.AGENT_EPISODE_SUMMARIZE, {
        workspaceId: "ws_1",
        sessionId: "session_1",
      })
    })
  })
})
