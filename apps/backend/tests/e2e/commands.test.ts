import { describe, test, expect } from "bun:test"
import { BotInvocationCapabilities, BotTraits, WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import {
  TestClient,
  loginAs,
  createWorkspace,
  createChannel,
  createScratchpad,
  joinWorkspace,
  joinStream,
  dispatchCommand,
  getBootstrap,
  listEvents,
  getUserId,
  createBot,
  createBotKey,
  botApiPost,
} from "../client"

const testRunId = Math.random().toString(36).substring(7)
const testEmail = (name: string) => `${name}-${testRunId}@test.com`

describe("Command Visibility E2E", () => {
  test("command events are only visible to the command author via bootstrap", async () => {
    const clientA = new TestClient()
    const clientB = new TestClient()

    const userA = await loginAs(clientA, testEmail("cmd-vis-a"), "User A")
    await loginAs(clientB, testEmail("cmd-vis-b"), "User B")

    const workspace = await createWorkspace(clientA, `Cmd Vis WS ${testRunId}`)
    const channel = await createChannel(clientA, workspace.id, `cmd-vis-${testRunId}`, "public")

    await joinWorkspace(clientB, workspace.id)
    await joinStream(clientB, workspace.id, channel.id)

    const cmdResult = await dispatchCommand(clientA, workspace.id, channel.id, "/invite @ghost")
    expect(cmdResult).toMatchObject({ success: true, command: "invite", args: "@ghost" })

    const bootstrapA = await getBootstrap(clientA, workspace.id, channel.id)
    const eventTypesA = bootstrapA.events.map((e) => e.eventType)
    expect(eventTypesA).toContain("command_dispatched")

    const userIdA = await getUserId(clientA, workspace.id, userA.id)
    const cmdEventA = bootstrapA.events.find((e) => e.eventType === "command_dispatched")
    expect(cmdEventA?.actorId).toBe(userIdA)

    const bootstrapB = await getBootstrap(clientB, workspace.id, channel.id)
    const eventTypesB = bootstrapB.events.map((e) => e.eventType)
    expect(eventTypesB).not.toContain("command_dispatched")
    expect(eventTypesB).not.toContain("command_completed")
    expect(eventTypesB).not.toContain("command_failed")
  })

  test("each user only sees their own command events", async () => {
    const clientA = new TestClient()
    const clientB = new TestClient()

    const userA = await loginAs(clientA, testEmail("cmd-both-a"), "User A")
    const userB = await loginAs(clientB, testEmail("cmd-both-b"), "User B")

    const workspace = await createWorkspace(clientA, `Cmd Both WS ${testRunId}`)
    const channel = await createChannel(clientA, workspace.id, `cmd-both-${testRunId}`, "public")

    await joinWorkspace(clientB, workspace.id)
    await joinStream(clientB, workspace.id, channel.id)

    const cmdA = await dispatchCommand(clientA, workspace.id, channel.id, "/invite @ghost-a")
    const cmdB = await dispatchCommand(clientB, workspace.id, channel.id, "/invite @ghost-b")

    const userIdA = await getUserId(clientA, workspace.id, userA.id)
    const userIdB = await getUserId(clientB, workspace.id, userB.id)

    const bootstrapA = await getBootstrap(clientA, workspace.id, channel.id)
    const cmdEventsA = bootstrapA.events.filter((e) => e.eventType === "command_dispatched")
    expect(cmdEventsA.length).toBe(1)
    expect(cmdEventsA[0].actorId).toBe(userIdA)
    expect((cmdEventsA[0].payload as { commandId: string }).commandId).toBe(cmdA.commandId)

    const bootstrapB = await getBootstrap(clientB, workspace.id, channel.id)
    const cmdEventsB = bootstrapB.events.filter((e) => e.eventType === "command_dispatched")
    expect(cmdEventsB.length).toBe(1)
    expect(cmdEventsB[0].actorId).toBe(userIdB)
    expect((cmdEventsB[0].payload as { commandId: string }).commandId).toBe(cmdB.commandId)
  })
})

interface LinkedPiSession {
  bot: { id: string; ownerUserId: string | null }
  apiKey: string
  streamId: string
  runtimeSessionId: string
  instanceId: string
}

async function createLinkedPiSession(
  client: TestClient,
  workspaceId: string,
  suffix: string,
  capabilityOverrides?: Record<string, unknown>
): Promise<LinkedPiSession> {
  const bot = await createBot(client, workspaceId, {
    type: "personal",
    name: `Pi ${suffix}`,
    slug: `pi-${suffix}`,
    traits: [BotTraits.ACTIVE_SCRATCHPAD, BotTraits.MENTIONABLE],
  })

  const apiKey = await createBotKey(client, workspaceId, bot.id, [
    WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE,
    WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE,
  ])

  const instanceId = `inst-${suffix}`
  const runtimeSessionId = `sess-${suffix}`

  const session = await botApiPost<{
    data: { activeStreamId: string; rootStreamId: string; runtimeSessionId: string }
  }>(client, workspaceId, "/bot-runtime/sessions", apiKey, {
    runtimeKind: "pi-local",
    instanceId,
    runtimeSessionId,
    displayName: `Pi ${suffix}`,
    localCwd: "/tmp/threa-test",
  })
  if (session.status !== 200) {
    throw new Error(`Create runtime session failed: ${JSON.stringify(session.data)}`)
  }

  const presence = await botApiPost(client, workspaceId, "/bot-runtime/presence", apiKey, {
    runtimeKind: "pi-local",
    instanceId,
    runtimeSessionId,
    displayName: `Pi ${suffix}`,
    status: "available",
    acceptingInvocations: true,
    capabilities: {
      runtimeSessionId,
      supportsActiveScratchpad: true,
      supportsPersistentSessions: true,
      supportsSessionControlCommands: true,
      sessionControlCommands: ["compact", "model", "thinking", "skill", "reload", "enqueue", "stop", "kick", "spawn"],
      thinkingLevels: ["off", "minimal", "low", "medium", "high"],
      modelSuggestions: [
        { value: "anthropic/claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
        { value: "openai/gpt-5-high", label: "GPT-5 High" },
      ],
      spawnRuntimes: [
        {
          value: "claude",
          label: "Claude Code",
          description: "/usr/local/bin/claude",
          thinkingLevels: ["low", "high"],
          models: [{ value: "opus", label: "Opus" }],
        },
        {
          value: "pi",
          label: "Pi",
          description: "/usr/local/bin/pi",
          thinkingLevels: ["off", "medium"],
          models: [{ value: "openai-codex/gpt-5.6-luna", label: "GPT-5.6 Luna" }],
        },
      ],
      spawnDefaultRuntime: "pi",
      ...capabilityOverrides,
    },
  })
  if (presence.status !== 200) {
    throw new Error(`Presence heartbeat failed: ${JSON.stringify(presence.data)}`)
  }

  return {
    bot,
    apiKey,
    streamId: session.data.data.activeStreamId,
    runtimeSessionId,
    instanceId,
  }
}

describe("Stream-scoped Pi session-control commands", () => {
  test("Pi session-control commands are only listed in linked Pi scratchpads", async () => {
    const client = new TestClient()
    await loginAs(client, testEmail("pi-cmd-list"), "Pi Command User")
    const workspace = await createWorkspace(client, `Pi Cmd WS ${testRunId}`)
    const linked = await createLinkedPiSession(client, workspace.id, `list-${testRunId}`)

    const linkedBootstrap = await getBootstrap(client, workspace.id, linked.streamId)
    const linkedCommands = linkedBootstrap.commands ?? []
    const linkedNames = linkedCommands.map((c) => c.name)
    expect({
      linked: linkedNames,
      retired: linkedNames.filter((name) => name === "steer" || name === "carry-on"),
    }).toEqual({
      linked: expect.arrayContaining([
        "compact",
        "model",
        "thinking",
        "skill",
        "reload",
        "enqueue",
        "stop",
        "kick",
        "spawn",
      ]),
      retired: [],
    })

    const thinkingCommand = linkedCommands.find((c) => c.name === "thinking")
    const thinkingSuggestions = thinkingCommand?.args?.find((a) => a.name === "level")?.suggestions
    expect(thinkingSuggestions?.map((s) => s.value)).toEqual(["off", "minimal", "low", "medium", "high"])

    const modelCommand = linkedCommands.find((c) => c.name === "model")
    const modelSuggestions = modelCommand?.args?.find((a) => a.name === "model")?.suggestions
    expect(modelSuggestions?.map((s) => s.value)).toEqual(["anthropic/claude-sonnet-4-6", "openai/gpt-5-high"])

    const spawnCommand = linkedCommands.find((c) => c.name === "spawn")
    const spawnSuggestions = spawnCommand?.args?.find((a) => a.name === "runtime")?.suggestions
    expect(spawnSuggestions).toEqual([
      {
        value: "claude",
        label: "Claude Code",
        description: "/usr/local/bin/claude",
        args: [
          { name: "/model", suggestions: [{ value: "opus", label: "Opus" }] },
          { name: "/thinking", suggestions: [{ value: "low" }, { value: "high" }] },
        ],
      },
      {
        value: "pi",
        label: "Pi",
        description: "/usr/local/bin/pi",
        args: [
          { name: "/model", suggestions: [{ value: "openai-codex/gpt-5.6-luna", label: "GPT-5.6 Luna" }] },
          { name: "/thinking", suggestions: [{ value: "off" }, { value: "medium" }] },
        ],
      },
    ])

    expect(spawnCommand?.args?.find((a) => a.name === "/model")?.suggestions).toEqual([
      { value: "openai-codex/gpt-5.6-luna", label: "GPT-5.6 Luna" },
    ])
    expect(spawnCommand?.args?.find((a) => a.name === "/thinking")?.suggestions).toEqual([
      { value: "off" },
      { value: "medium" },
    ])

    const claim = await botApiPost(client, workspace.id, "/bot-invocations/claim", linked.apiKey, {
      runtimeKind: "pi-local",
      instanceId: linked.instanceId,
      runtimeSessionId: linked.runtimeSessionId,
      supportedCapabilities: [BotInvocationCapabilities.ACTIVE_SCRATCHPAD, BotInvocationCapabilities.SESSION_CONTROL],
      claimTtlSeconds: 120,
    })
    expect(claim.status).toBe(200)
    const afterClaimBootstrap = await getBootstrap(client, workspace.id, linked.streamId)
    const afterClaimNames = afterClaimBootstrap.commands?.map((c) => c.name) ?? []
    expect(afterClaimNames).toContain("model")

    const downgradedPresence = await botApiPost(client, workspace.id, "/bot-runtime/presence", linked.apiKey, {
      runtimeKind: "pi-local",
      instanceId: linked.instanceId,
      runtimeSessionId: linked.runtimeSessionId,
      displayName: `Pi list-${testRunId}`,
      status: "available",
      acceptingInvocations: true,
      capabilities: {
        runtimeSessionId: linked.runtimeSessionId,
        supportsActiveScratchpad: true,
      },
    })
    expect(downgradedPresence.status).toBe(200)
    const afterDowngradeBootstrap = await getBootstrap(client, workspace.id, linked.streamId)
    const afterDowngradeNames = afterDowngradeBootstrap.commands?.map((c) => c.name) ?? []
    expect(afterDowngradeNames).not.toContain("model")

    const scratchpad = await createScratchpad(client, workspace.id, "off")
    const unlinkedBootstrap = await getBootstrap(client, workspace.id, scratchpad.id)
    const unlinkedNames = unlinkedBootstrap.commands?.map((c) => c.name) ?? []
    expect(unlinkedNames).not.toContain("compact")
    expect(unlinkedNames).not.toContain("thinking")

    const channel = await createChannel(client, workspace.id, `pi-cmd-${testRunId}`, "public")
    const channelBootstrap = await getBootstrap(client, workspace.id, channel.id)
    const channelNames = channelBootstrap.commands?.map((c) => c.name) ?? []
    expect(channelNames).toContain("invite")
    expect(channelNames).not.toContain("compact")
  })

  test("runtime command dispatch creates a targeted session-control invocation", async () => {
    const client = new TestClient()
    await loginAs(client, testEmail("pi-cmd-dispatch"), "Pi Command User")
    const workspace = await createWorkspace(client, `Pi Cmd Dispatch WS ${testRunId}`)
    const linked = await createLinkedPiSession(client, workspace.id, `dispatch-${testRunId}`)

    const dispatch = await dispatchCommand(client, workspace.id, linked.streamId, "/thinking high")
    expect(dispatch.success).toBe(true)
    expect(dispatch.command).toBe("thinking")
    expect((dispatch.event.payload as { executionKind?: string }).executionKind).toBe("bot-runtime")

    const claim = await botApiPost<{
      data: {
        id: string
        requiredCapability: string
        metadata: Record<string, unknown>
        runtimeSessionId: string | null
        claimToken: string
      } | null
    }>(client, workspace.id, "/bot-invocations/claim", linked.apiKey, {
      runtimeKind: "pi-local",
      instanceId: linked.instanceId,
      runtimeSessionId: linked.runtimeSessionId,
      supportedCapabilities: [BotInvocationCapabilities.SESSION_CONTROL],
      claimTtlSeconds: 120,
    })

    expect(claim.status).toBe(200)
    expect(claim.data.data).not.toBeNull()
    expect(claim.data.data?.requiredCapability).toBe(BotInvocationCapabilities.SESSION_CONTROL)
    expect(claim.data.data?.runtimeSessionId).toBe(linked.runtimeSessionId)
    const command = claim.data.data?.metadata.command as { name?: string; id?: string } | undefined
    expect(command?.name).toBe("thinking")
    expect(command?.id).toBe(dispatch.commandId)
  })

  test("session-control invocation completion writes command_completed", async () => {
    const client = new TestClient()
    await loginAs(client, testEmail("pi-cmd-complete"), "Pi Command User")
    const workspace = await createWorkspace(client, `Pi Cmd Complete WS ${testRunId}`)
    const linked = await createLinkedPiSession(client, workspace.id, `complete-${testRunId}`)

    const dispatch = await dispatchCommand(client, workspace.id, linked.streamId, "/thinking high")

    const claim = await botApiPost<{
      data: {
        id: string
        metadata: Record<string, unknown>
        claimToken: string
      } | null
    }>(client, workspace.id, "/bot-invocations/claim", linked.apiKey, {
      runtimeKind: "pi-local",
      instanceId: linked.instanceId,
      runtimeSessionId: linked.runtimeSessionId,
      supportedCapabilities: [BotInvocationCapabilities.SESSION_CONTROL],
      claimTtlSeconds: 120,
    })
    expect(claim.status).toBe(200)
    const invocation = claim.data.data
    if (!invocation) throw new Error("Expected to claim the dispatched invocation")
    const metadataCommand = invocation.metadata.command as { id: string }
    expect(metadataCommand.id).toBe(dispatch.commandId)

    const complete = await botApiPost(
      client,
      workspace.id,
      `/bot-invocations/${invocation.id}/complete`,
      linked.apiKey,
      {
        instanceId: linked.instanceId,
        claimToken: invocation.claimToken,
        finalMessageMarkdown: "Thinking level changed: `low` → `high`",
      }
    )
    expect(complete.status).toBe(200)

    const events = await listEvents(client, workspace.id, linked.streamId)
    const completed = events.find((event) => event.eventType === "command_completed")
    expect(completed).toBeDefined()
    expect((completed?.payload as { commandId?: string } | undefined)?.commandId).toBe(dispatch.commandId)
  })
})
