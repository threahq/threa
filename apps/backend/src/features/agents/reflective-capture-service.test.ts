import type { MemoServiceLike, CaptureSessionReflectionResult } from "@threahq/memory"
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Pool } from "pg"
import { MemoryModes, StreamTypes, AgentSessionStatuses } from "@threahq/types"
import type { Message } from "../messaging"
import { MessageRepository } from "../messaging"
import { RecordStreamRepository, type RecordStream } from "@threahq/record"
import { AgentSessionRepository, type AgentSession, type AgentSessionStep } from "./session-repository"
import { ReflectiveCaptureService } from "./reflective-capture-service"

function makeSession(overrides?: Partial<AgentSession>): AgentSession {
  return {
    id: "session_1",
    workspaceId: "ws_1",
    streamId: "stream_1",
    personaId: "persona_1",
    triggerMessageId: "msg_trigger_1",
    triggerMessageRevision: null,
    supersedesSessionId: null,
    status: AgentSessionStatuses.COMPLETED,
    currentStep: 0,
    currentStepType: null,
    serverId: null,
    callbackTokenHash: null,
    replyKeyGeneration: null,
    heartbeatAt: null,
    abortRequestedAt: null,
    responseMessageId: "msg_agent_1",
    error: null,
    lastSeenSequence: 10n,
    sentMessageIds: ["msg_agent_1"],
    contextMessageIds: [],
    episodeSummary: null,
    responseValidationFailed: false,
    providerFailedRoute: null,
    reflectiveCapturedAt: null,
    createdAt: new Date("2026-06-10T09:00:00.000Z"),
    completedAt: new Date("2026-06-10T09:05:00.000Z"),
    ...overrides,
  }
}

function makeMessage(id: string, content: string): Message {
  return {
    id,
    streamId: "stream_1",
    sequence: 1n,
    authorId: "usr_1",
    authorType: "user",
    contentJson: { type: "doc", content: [] },
    contentMarkdown: content,
    replyCount: 0,
    reactions: {},
    metadata: {},
    conversationIntent: null,
    revision: 1,
    clientMessageId: null,
    sentVia: null,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date("2026-06-10T09:00:00.000Z"),
    ciphertext: null,
    envelope: null,
    e2eVersion: null,
  }
}

function digestStep(findings: string, audienceBrowses?: boolean): AgentSessionStep {
  return {
    id: "step_1",
    sessionId: "session_1",
    stepNumber: 1,
    stepType: "turn_digest",
    content: { findings, ...(audienceBrowses === undefined ? {} : { audienceBrowses }) },
    contentCiphertext: null,
    contentEnvelope: null,
    sources: null,
    messageId: null,
    tokensUsed: null,
    startedAt: new Date("2026-06-10T09:01:00.000Z"),
    completedAt: new Date("2026-06-10T09:02:00.000Z"),
  }
}

function makeStream(overrides?: Partial<RecordStream>): RecordStream {
  return {
    id: "stream_1",
    workspaceId: "ws_1",
    type: StreamTypes.SCRATCHPAD,
    rootStreamId: null,
    memoryMode: MemoryModes.AUTO,
    ...overrides,
  } as RecordStream
}

function makeMemoService(result: CaptureSessionReflectionResult) {
  const captureSessionReflection = mock(async () => result)
  const service = {
    processBatch: async () => ({ processed: 0, memosCreated: 0 }),
    saveMemo: async () => ({ ok: false as const, reason: "no_source_messages" as const }),
    saveMemoGenerated: async () => ({ ok: false as const, reason: "no_source_messages" as const }),
    captureSessionReflection,
  } satisfies MemoServiceLike
  return { service, captureSessionReflection }
}

describe("ReflectiveCaptureService", () => {
  afterEach(() => mock.restore())

  beforeEach(() => {
    spyOn(RecordStreamRepository, "findById").mockResolvedValue(makeStream())
  })

  function service(memoService: MemoServiceLike) {
    return new ReflectiveCaptureService({ pool: {} as Pool, memoService })
  }

  test("captures a research session: claims the marker then delegates to the memo pipeline", async () => {
    const { service: memoService, captureSessionReflection } = makeMemoService({
      classified: true,
      captured: 1,
      deduped: 0,
    })
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(makeSession())
    spyOn(MessageRepository, "findById").mockResolvedValue(makeMessage("msg_trigger_1", "how do we deploy?"))
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([
      digestStep("Deploys run Fridays after the smoke suite."),
    ])
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_agent_1", makeMessage("msg_agent_1", "We deploy on Fridays only.")]])
    )
    const claim = spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(true)

    const result = await service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })

    expect(result).toEqual({ captured: 1 })
    expect(claim).toHaveBeenCalledTimes(1)
    expect(claim).toHaveBeenCalledWith(expect.anything(), "ws_1", "session_1", expect.any(Date))
    expect(captureSessionReflection).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws_1",
        streamId: "stream_1",
        sessionId: "session_1",
        anchorMessageId: "msg_trigger_1",
        participantIds: ["usr_1"],
        requiresBrowse: true,
      })
    )
  })

  test("no-ops when the session was already captured (idempotent)", async () => {
    const { service: memoService, captureSessionReflection } = makeMemoService({
      classified: false,
      captured: 0,
      deduped: 0,
    })
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(
      makeSession({ reflectiveCapturedAt: new Date("2026-06-10T09:06:00.000Z") })
    )
    const claim = spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(true)

    const result = await service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })

    expect(result).toEqual({ captured: 0 })
    expect(claim).not.toHaveBeenCalled()
    expect(captureSessionReflection).not.toHaveBeenCalled()
  })

  test("should capture nothing when the session did no research", async () => {
    const { service: memoService, captureSessionReflection } = makeMemoService({
      classified: true,
      captured: 1,
      deduped: 0,
    })
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(makeSession())
    spyOn(MessageRepository, "findById").mockResolvedValue(makeMessage("msg_trigger_1", "thanks!"))
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([])
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_agent_1", makeMessage("msg_agent_1", "You're welcome.")]])
    )
    spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(true)

    const result = await service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })

    expect({ result, captures: captureSessionReflection.mock.calls }).toEqual({ result: { captured: 0 }, captures: [] })
  })

  test("claims but never captures when the stream has memory automation off", async () => {
    const { service: memoService, captureSessionReflection } = makeMemoService({
      classified: false,
      captured: 0,
      deduped: 0,
    })
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(makeSession())
    spyOn(RecordStreamRepository, "findById").mockResolvedValue(
      makeStream({ type: StreamTypes.ASIDE, memoryMode: MemoryModes.OFF })
    )
    const digestSteps = spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([
      digestStep("Deploys run Fridays after the smoke suite."),
    ])
    const claim = spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(true)

    const result = await service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })

    expect(result).toEqual({ captured: 0 })
    expect(claim).toHaveBeenCalledTimes(1)
    expect(captureSessionReflection).not.toHaveBeenCalled()
    expect(digestSteps).not.toHaveBeenCalled()
  })

  test("a thread follows its root's memory mode (INV-62)", async () => {
    const { service: memoService, captureSessionReflection } = makeMemoService({
      classified: false,
      captured: 0,
      deduped: 0,
    })
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(makeSession({ streamId: "stream_thread" }))
    spyOn(RecordStreamRepository, "findById").mockImplementation(async (_db, _workspaceId, id) =>
      id === "stream_thread"
        ? makeStream({ id: "stream_thread", type: StreamTypes.THREAD, rootStreamId: "stream_root" })
        : makeStream({ id: "stream_root", memoryMode: MemoryModes.OFF })
    )
    spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(true)

    const result = await service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })

    expect(result).toEqual({ captured: 0 })
    expect(captureSessionReflection).not.toHaveBeenCalled()
  })

  test("releases the claim when the capture work throws, so a retry can recover", async () => {
    const captureSessionReflection = mock(async () => {
      throw new Error("embed provider timeout")
    })
    const memoService = {
      processBatch: async () => ({ processed: 0, memosCreated: 0 }),
      saveMemo: async () => ({ ok: false as const, reason: "no_source_messages" as const }),
      saveMemoGenerated: async () => ({ ok: false as const, reason: "no_source_messages" as const }),
      captureSessionReflection,
    } satisfies MemoServiceLike
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(makeSession())
    spyOn(MessageRepository, "findById").mockResolvedValue(makeMessage("msg_trigger_1", "how do we deploy?"))
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([digestStep("Deploys run Fridays.")])
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_agent_1", makeMessage("msg_agent_1", "We deploy Fridays.")]])
    )
    spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(true)
    const release = spyOn(AgentSessionRepository, "clearReflectiveCaptured").mockResolvedValue(undefined)

    await expect(service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })).rejects.toThrow(
      "embed provider timeout"
    )
    expect(release).toHaveBeenCalledWith(expect.anything(), "ws_1", "session_1")
  })

  test("no-ops when it loses the claim race to a concurrent delivery", async () => {
    const { service: memoService, captureSessionReflection } = makeMemoService({
      classified: false,
      captured: 0,
      deduped: 0,
    })
    spyOn(AgentSessionRepository, "findById").mockResolvedValue(makeSession())
    spyOn(MessageRepository, "findById").mockResolvedValue(makeMessage("msg_trigger_1", "how do we deploy?"))
    spyOn(AgentSessionRepository, "findStepsBySession").mockResolvedValue([digestStep("Deploys run Fridays.")])
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AgentSessionRepository, "setReflectiveCaptured").mockResolvedValue(false)

    const result = await service(memoService).capture({ workspaceId: "ws_1", sessionId: "session_1" })

    expect(result).toEqual({ captured: 0 })
    expect(captureSessionReflection).not.toHaveBeenCalled()
  })
})
