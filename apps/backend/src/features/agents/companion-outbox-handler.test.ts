import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { AuthorTypes, CompanionModes, StreamTypes, AgentSessionStatuses } from "@threahq/types"
import { mockCursorLock } from "../../lib/outbox/cursor-lock.test-helper"
import { OutboxRepository } from "@threahq/backend-common"
import { StreamRepository } from "../streams"
import { E2eStreamsRepository } from "../e2e-streams"
import { CompanionHandler } from "./companion-outbox-handler"
import { PersonaRepository } from "./persona-repository"
import { PersonaConfigDraftRepository } from "./persona-config-draft-repository"
import { AgentSessionRepository } from "./session-repository"
import { SubagentRunRepository } from "../subagents"
import { MESSAGE_METADATA_COMMAND_KEY } from "../messaging"

function makeStream(overrides: Partial<Record<string, any>>): any {
  return {
    id: "stream_x",
    workspaceId: "ws_1",
    type: StreamTypes.SCRATCHPAD,
    displayName: null,
    slug: null,
    description: null,
    visibility: "private",
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    companionMode: CompanionModes.OFF,
    companionPersonaId: null,
    createdBy: "usr_1",
    createdAt: new Date(),
    updatedAt: new Date(),
    archivedAt: null,
    ...overrides,
  }
}

const activePersona = {
  id: "persona_scratchpad",
  status: "active",
} as any

function mockUserMessageEvent(streamId: string, metadata: Record<string, string> = {}) {
  spyOn(OutboxRepository, "fetchAfterId").mockResolvedValue([
    {
      id: 1n,
      eventType: "message:created",
      payload: {
        workspaceId: "ws_1",
        streamId,
        event: {
          actorId: "usr_author",
          actorType: AuthorTypes.USER,
          sequence: 5,
          payload: {
            messageId: "msg_1",
            metadata,
          },
        },
      },
      createdAt: new Date("2026-02-19T12:00:00.000Z"),
    } as any,
  ])
}

function createHandler() {
  const completed = mockCursorLock()

  const jobQueue = {
    send: mock(async () => "queue_1"),
  } as any

  const handler = new CompanionHandler({} as any, jobQueue, { debounceMs: 0, maxWaitMs: 0 })
  return { handler, completed, jobQueue }
}

function makeChannelThread() {
  const thread = makeStream({
    id: "stream_subagent_thread",
    type: StreamTypes.THREAD,
    parentStreamId: "stream_channel_root",
    rootStreamId: "stream_channel_root",
    companionMode: CompanionModes.OFF,
    companionPersonaId: null,
  })
  const channel = makeStream({
    id: "stream_channel_root",
    type: StreamTypes.CHANNEL,
    companionMode: CompanionModes.OFF,
    companionPersonaId: null,
  })
  spyOn(StreamRepository, "findById").mockImplementation(async (_db: any, _workspaceId: string, id: string) => {
    if (id === "stream_subagent_thread") return thread
    if (id === "stream_channel_root") return channel
    return null
  })
}

describe("CompanionHandler", () => {
  beforeEach(() => {
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(false)
    spyOn(PersonaConfigDraftRepository, "findByTestStreamId").mockResolvedValue(null)
    spyOn(SubagentRunRepository, "findActiveByThreadStreamId").mockResolvedValue(null)
    spyOn(StreamRepository, "findAgents").mockResolvedValue(new Map())
  })

  afterEach(() => {
    mock.restore()
  })

  it("should not dispatch in a thread that kept companion on when its root scratchpad's agent is a bot", async () => {
    mockUserMessageEvent("stream_thread_bot")
    const thread = makeStream({
      id: "stream_thread_bot",
      type: StreamTypes.THREAD,
      parentStreamId: "stream_scratchpad_bot",
      rootStreamId: "stream_scratchpad_bot",
      companionMode: CompanionModes.ON,
      companionPersonaId: "persona_scratchpad",
    })
    spyOn(StreamRepository, "findById").mockResolvedValue(thread)
    const findAgents = spyOn(StreamRepository, "findAgents").mockResolvedValue(
      new Map([["stream_scratchpad_bot", { agentBotId: "bot_desk", agentModel: null }]])
    )
    spyOn(PersonaRepository, "findById").mockResolvedValue(activePersona)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(findAgents).toHaveBeenCalledWith(expect.anything(), "ws_1", ["stream_scratchpad_bot"])
    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it("dispatches persona agent for messages in a thread whose root is a scratchpad with companion on", async () => {
    mockUserMessageEvent("stream_thread_nested")

    const thread = makeStream({
      id: "stream_thread_nested",
      type: StreamTypes.THREAD,
      parentStreamId: "stream_scratchpad_root",
      parentMessageId: "msg_parent",
      rootStreamId: "stream_scratchpad_root",
      companionMode: CompanionModes.OFF,
      companionPersonaId: null,
    })
    const rootScratchpad = makeStream({
      id: "stream_scratchpad_root",
      type: StreamTypes.SCRATCHPAD,
      companionMode: CompanionModes.ON,
      companionPersonaId: "persona_scratchpad",
    })

    spyOn(StreamRepository, "findById").mockImplementation(async (_db: any, _workspaceId: string, id: string) => {
      if (id === "stream_thread_nested") return thread
      if (id === "stream_scratchpad_root") return rootScratchpad
      return null
    })
    const personaLookup = spyOn(PersonaRepository, "findById").mockResolvedValue(activePersona)
    const sessionLookup = spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(personaLookup).toHaveBeenCalledWith(expect.anything(), "ws_1", "persona_scratchpad")
    expect(sessionLookup).toHaveBeenCalledWith(expect.anything(), "ws_1", "stream_thread_nested")
    expect(jobQueue.send).toHaveBeenCalledWith("persona.agent", {
      workspaceId: "ws_1",
      streamId: "stream_thread_nested",
      messageId: "msg_1",
      personaId: "persona_scratchpad",
      triggeredBy: "usr_author",
    })
  })

  it("does not dispatch for threads whose root is a channel", async () => {
    mockUserMessageEvent("stream_thread_channel")

    const thread = makeStream({
      id: "stream_thread_channel",
      type: StreamTypes.THREAD,
      parentStreamId: "stream_channel_root",
      parentMessageId: "msg_parent",
      rootStreamId: "stream_channel_root",
      companionMode: CompanionModes.OFF,
    })
    const rootChannel = makeStream({
      id: "stream_channel_root",
      type: StreamTypes.CHANNEL,
      companionMode: CompanionModes.ON,
      companionPersonaId: "persona_channel",
    })

    spyOn(StreamRepository, "findById").mockImplementation(async (_db: any, _workspaceId: string, id: string) => {
      if (id === "stream_thread_channel") return thread
      if (id === "stream_channel_root") return rootChannel
      return null
    })
    const personaSpy = spyOn(PersonaRepository, "findById").mockResolvedValue(activePersona)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).not.toHaveBeenCalled()
    expect(personaSpy).not.toHaveBeenCalled()
  })

  it("does not dispatch for messages on end-to-end encrypted streams", async () => {
    spyOn(E2eStreamsRepository, "isE2eStream").mockResolvedValue(true)
    mockUserMessageEvent("stream_e2e")

    const streamSpy = spyOn(StreamRepository, "findById").mockResolvedValue(
      makeStream({ id: "stream_e2e", companionMode: CompanionModes.ON, companionPersonaId: "persona_scratchpad" })
    )

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(streamSpy).not.toHaveBeenCalled()
    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it("should not dispatch when the message is in a shared copy", async () => {
    mockUserMessageEvent("stream_copy")
    spyOn(StreamRepository, "findById").mockResolvedValue(
      makeStream({
        id: "stream_copy",
        companionMode: CompanionModes.ON,
        companionPersonaId: "persona_pinned",
        originWorkspaceId: "ws_host",
      })
    )
    spyOn(PersonaRepository, "findById").mockResolvedValue({ id: "persona_pinned", status: "active" } as any)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it("carries personaDraftId when the message lands in a bound test scratchpad", async () => {
    mockUserMessageEvent("stream_test")

    const testScratchpad = makeStream({
      id: "stream_test",
      type: StreamTypes.SCRATCHPAD,
      companionMode: CompanionModes.ON,
      companionPersonaId: "persona_system_ariadne",
    })
    spyOn(StreamRepository, "findById").mockResolvedValue(testScratchpad)
    spyOn(PersonaRepository, "findById").mockResolvedValue({ id: "persona_system_ariadne", status: "active" } as any)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)
    spyOn(PersonaConfigDraftRepository, "findByTestStreamId").mockResolvedValue({
      id: "pcd_1",
      workspaceId: "ws_1",
      agentId: "persona_system_ariadne",
    })

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).toHaveBeenCalledWith(
      "persona.agent",
      expect.objectContaining({
        streamId: "stream_test",
        personaId: "persona_system_ariadne",
        personaDraftId: "pcd_1",
      })
    )
  })

  it("falls back to the built-in default (never the user/workspace default) for a legacy NULL pointer", async () => {
    mockUserMessageEvent("stream_unpinned")

    const scratchpad = makeStream({
      id: "stream_unpinned",
      type: StreamTypes.SCRATCHPAD,
      companionMode: CompanionModes.ON,
      companionPersonaId: null,
      createdBy: "usr_creator",
    })
    spyOn(StreamRepository, "findById").mockResolvedValue(scratchpad)
    const findById = spyOn(PersonaRepository, "findById")
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)
    const systemDefault = spyOn(PersonaRepository, "getSystemDefault").mockResolvedValue({
      id: "persona_system_ariadne",
      status: "active",
    } as any)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(findById).not.toHaveBeenCalled()
    expect(systemDefault).toHaveBeenCalledWith({}, "ws_1")
    expect(jobQueue.send).toHaveBeenCalledWith(
      "persona.agent",
      expect.objectContaining({
        streamId: "stream_unpinned",
        personaId: "persona_system_ariadne",
      })
    )
  })

  it("uses the pinned persona directly when the scratchpad has an active explicit pick", async () => {
    mockUserMessageEvent("stream_pinned")

    const scratchpad = makeStream({
      id: "stream_pinned",
      type: StreamTypes.SCRATCHPAD,
      companionMode: CompanionModes.ON,
      companionPersonaId: "persona_pinned",
    })
    spyOn(StreamRepository, "findById").mockResolvedValue(scratchpad)
    spyOn(PersonaRepository, "findById").mockResolvedValue({ id: "persona_pinned", status: "active" } as any)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)
    const systemDefault = spyOn(PersonaRepository, "getSystemDefault")

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(systemDefault).not.toHaveBeenCalled()
    expect(jobQueue.send).toHaveBeenCalledWith(
      "persona.agent",
      expect.objectContaining({ streamId: "stream_pinned", personaId: "persona_pinned" })
    )
  })

  it("does not dispatch for threads under a scratchpad whose companion mode is off", async () => {
    mockUserMessageEvent("stream_thread_off")

    const thread = makeStream({
      id: "stream_thread_off",
      type: StreamTypes.THREAD,
      parentStreamId: "stream_scratchpad_off",
      parentMessageId: "msg_parent",
      rootStreamId: "stream_scratchpad_off",
      companionMode: CompanionModes.OFF,
    })
    const rootScratchpad = makeStream({
      id: "stream_scratchpad_off",
      type: StreamTypes.SCRATCHPAD,
      companionMode: CompanionModes.OFF,
    })

    spyOn(StreamRepository, "findById").mockImplementation(async (_db: any, _workspaceId: string, id: string) => {
      if (id === "stream_thread_off") return thread
      if (id === "stream_scratchpad_off") return rootScratchpad
      return null
    })
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).not.toHaveBeenCalled()
  })
  it("wakes the run's persona in a subagent thread under a channel, which has no companion mode", async () => {
    mockUserMessageEvent("stream_subagent_thread")
    makeChannelThread()
    spyOn(SubagentRunRepository, "findActiveByThreadStreamId").mockResolvedValue({
      id: "subagent_1",
      personaId: "persona_delegated",
      status: "active",
    } as any)
    const personaLookup = spyOn(PersonaRepository, "findById").mockResolvedValue({
      id: "persona_delegated",
      status: "active",
    } as any)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).toHaveBeenCalledWith("persona.agent", {
      workspaceId: "ws_1",
      streamId: "stream_subagent_thread",
      messageId: "msg_1",
      personaId: "persona_delegated",
      triggeredBy: "usr_author",
    })
    expect(personaLookup).toHaveBeenCalledWith(expect.anything(), "ws_1", "persona_delegated")
  })

  it("stops waking a subagent thread once the run is terminal", async () => {
    mockUserMessageEvent("stream_subagent_thread")
    makeChannelThread()
    spyOn(SubagentRunRepository, "findActiveByThreadStreamId").mockResolvedValue(null)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it("should not dispatch when the message carries slash-command metadata", async () => {
    mockUserMessageEvent("stream_cmd", { [MESSAGE_METADATA_COMMAND_KEY]: "spawn" })
    spyOn(StreamRepository, "findById").mockResolvedValue(
      makeStream({ id: "stream_cmd", companionMode: CompanionModes.ON, companionPersonaId: "persona_scratchpad" })
    )
    spyOn(PersonaRepository, "findById").mockResolvedValue(activePersona)
    spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue(null)

    const { handler, completed, jobQueue } = createHandler()
    handler.handle()
    await completed

    expect(jobQueue.send).not.toHaveBeenCalled()
  })

  it.each([AgentSessionStatuses.PENDING, AgentSessionStatuses.RUNNING])(
    "should not dispatch when the stream's last session is still %s",
    async (status) => {
      mockUserMessageEvent("stream_busy")
      spyOn(StreamRepository, "findById").mockResolvedValue(
        makeStream({ id: "stream_busy", companionMode: CompanionModes.ON, companionPersonaId: "persona_scratchpad" })
      )
      spyOn(PersonaRepository, "findById").mockResolvedValue(activePersona)
      spyOn(AgentSessionRepository, "findLatestByStream").mockResolvedValue({
        id: "session_busy",
        status,
        lastSeenSequence: null,
      } as any)

      const { handler, completed, jobQueue } = createHandler()
      handler.handle()
      await completed

      expect(jobQueue.send).not.toHaveBeenCalled()
    }
  )
})
