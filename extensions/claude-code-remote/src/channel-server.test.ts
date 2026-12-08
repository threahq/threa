import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BotRuntimeTransport } from "@threahq/bot-runtime-client"
import {
  ThreaClient,
  type ClaimedDelegation,
  type DecisionOutcome,
  type DecisionRequest,
  type DecisionRequestInput,
  type DelegationClient,
  type DeliveredTurn,
  type RemoteSessionConfig,
} from "@threahq/remote-session"
import { CHANNEL_SOURCE, ChannelServer, buildInstructions, channelTools } from "./channel-server"
import type { CarryOnController } from "./carry-on"
import { StopHookListener } from "./stop-hook-listener"

describe("buildInstructions", () => {
  test("in hook mode says the request closes when the turn ends, not on reply", () => {
    const text = buildInstructions({ permissionRelay: false, hookMode: true })
    const replyTool = channelTools(true).find((tool) => tool.name === "reply")!
    expect({
      closesByItself: text.includes("closes by itself when you finish your turn"),
      replyCloses: text.includes("`reply` posts the message AND closes"),
      toolDoesNotClose: replyTool.description.includes("does not close the request"),
    }).toEqual({ closesByItself: true, replyCloses: false, toolDoesNotClose: true })
  })
})

function makeConfig(): RemoteSessionConfig {
  return {
    baseUrl: "https://threa.test",
    workspaceId: "ws_1",
    apiKey: "threa_bk_test",
    displayName: "Claude Code - test",
    instanceId: "cc-test",
    runtimeSessionId: "ccs-test",
    permissionRelay: false,
    pollMs: 60_000,
    idleTimeoutMs: 60_000,
    sealedFullTrace: true,
    keyScope: "host",
    traceMode: "headline",
  }
}

function makeFakeTransport(): BotRuntimeTransport {
  return {
    connect: async () => {},
    disconnect: () => {},
    socketConnected: false,
    sendHello: () => {},
    recordSteps: async () => {},
    observeClaim: () => ({
      sync: async () => {},
      unregister: () => {},
      dispose: () => {},
    }),
    updatePresence: async () => {},
  } as unknown as BotRuntimeTransport
}

function claimedDelegation(id: string): ClaimedDelegation {
  return {
    id,
    streamId: "stream_1",
    title: "Fix the flaky test",
    status: "claimed",
    brief: "The suite is flaky in CI. Find and fix the race.",
    contextRefs: ["memo:memo_1"],
    claimToken: `token-${id}`,
    claimExpiresAt: "2026-07-12T10:15:00.000Z",
    createdAt: "2026-07-12T10:00:00.000Z",
    statusChangedAt: "2026-07-12T10:00:00.000Z",
  }
}

interface DelegationCalls {
  statuses: string[]
  completes: Array<{ id: string; resultMarkdown?: string }>
  fails: Array<{ id: string; errorMessage: string }>
  releases: Array<{ id: string }>
}

/** One open delegation, then an empty queue — the runner claims it and waits on the executor. */
function stubDelegationClient(id: string): { client: DelegationClient; calls: DelegationCalls } {
  const calls: DelegationCalls = { statuses: [], completes: [], fails: [], releases: [] }
  let listed = false
  const client = {
    listOpen: async () => {
      if (listed) return []
      listed = true
      return [claimedDelegation(id)]
    },
    claim: async () => claimedDelegation(id),
    heartbeat: async () => ({ claimExpiresAt: "2026-07-12T10:30:00.000Z" }),
    reportStatus: async (_id: string, _token: string, note: string) => {
      calls.statuses.push(note)
      return claimedDelegation(id)
    },
    complete: async (completedId: string, _token: string, body: { resultMarkdown?: string }) => {
      calls.completes.push({ id: completedId, resultMarkdown: body.resultMarkdown })
      return claimedDelegation(id)
    },
    fail: async (failedId: string, _token: string, errorMessage: string) => {
      calls.fails.push({ id: failedId, errorMessage })
      return claimedDelegation(id)
    },
    release: async (releasedId: string) => {
      calls.releases.push({ id: releasedId })
      return claimedDelegation(id)
    },
  } as unknown as DelegationClient
  return { client, calls }
}

const flush = () => new Promise((r) => setTimeout(r, 20))

async function startDelegatingServer(id: string) {
  const config = { ...makeConfig(), delegations: true }
  const { client, calls } = stubDelegationClient(id)
  const server = new ChannelServer(config, new ThreaClient(config), makeFakeTransport(), CHANNEL_SOURCE, client)
  spyOn(server.session, "start").mockResolvedValue()
  spyOn(server.session, "shutdown").mockResolvedValue()
  await server.start()
  await flush()
  return { server, calls }
}

describe("ChannelServer delegations", () => {
  test("claims on start, routes send to the card's progress note, and completes with the reply text", async () => {
    const { server, calls } = await startDelegatingServer("dlg_1")

    const sent = await server.handleToolCall("send", "dlg_1", "Reproduced it; fixing.")
    expect(sent.ok).toBe(true)
    expect(calls.statuses).toEqual(["Reproduced it; fixing."])

    const replied = await server.handleToolCall("reply", "dlg_1", "Fixed in abc123.")
    expect(replied.ok).toBe(true)
    await flush()
    expect(calls.completes).toEqual([{ id: "dlg_1", resultMarkdown: "Fixed in abc123." }])
    expect(calls.fails).toHaveLength(0)

    await server.shutdown()
  })

  test("reconnect stops delegation intake and rechecks active work before non-force handoff", async () => {
    const server = new ChannelServer(makeConfig(), new ThreaClient(makeConfig()), makeFakeTransport())
    const internals = server as any
    let stopped = false
    internals.delegations = {
      stop: () => {
        stopped = true
        internals.openDelegations.set("dlg_race", { reject: () => {}, clear: () => {} })
        return Promise.resolve()
      },
    }

    await expect(internals.stopDelegationsForReconnect(false)).rejects.toThrow("Claude became busy")
    expect(stopped).toBe(true)
  })

  test("shutdown aborts and releases an in-flight delegation", async () => {
    const { server, calls } = await startDelegatingServer("dlg_1")
    await server.shutdown()
    expect(calls.releases).toEqual([{ id: "dlg_1" }])
    expect(calls.fails).toHaveLength(0)
    expect(calls.completes).toHaveLength(0)
  })
})

describe("react tool", () => {
  function reactServer() {
    const config = makeConfig()
    const server = new ChannelServer(config, new ThreaClient(config), makeFakeTransport())
    return { server, react: spyOn(server.session, "react") }
  }

  test("reacts to the named message through the session", async () => {
    const { server, react } = reactServer()
    react.mockResolvedValue()
    const added = await server.handleReact({ message_id: "msg_1", emoji: ":tada:" })
    const removed = await server.handleReact({ message_id: "msg_2", emoji: ":tada:", remove: true })
    expect({ added, removed, calls: react.mock.calls }).toEqual({
      added: { ok: true, message: "Added :tada: on msg_1." },
      removed: { ok: true, message: "Removed :tada: on msg_2." },
      calls: [[{ emoji: ":tada:", messageId: "msg_1" }], [{ emoji: ":tada:", messageId: "msg_2", remove: true }]],
    })
  })
})

/** A relay-enabled server with the MCP wire and Threa session stubbed for direct permission-path calls. */
/** A channel server whose session is stubbed to hold delivered turns in flight until a closing call. */
function stubbedTurnServer(config: RemoteSessionConfig, stopHooks?: StopHookListener) {
  const server = new ChannelServer(
    config,
    new ThreaClient(config),
    makeFakeTransport(),
    CHANNEL_SOURCE,
    undefined,
    stopHooks
  )
  const internals = server as unknown as {
    mcp: { notification: (msg: { method: string; params: Record<string, unknown> }) => Promise<void> }
    deliverToClaude: (turn: DeliveredTurn) => Promise<void>
    handlePermissionRequest: (params: {
      request_id: string
      tool_name: string
      description: string
      input_preview: string
    }) => Promise<void>
    tracer: { endTurn: (invocationId: string) => void }
    carryOn: Pick<CarryOnController, "onApiError" | "onTurnClosed" | "stop"> | undefined
  }
  const notifications: Array<{ method: string; params: Record<string, unknown> }> = []
  spyOn(internals.mcp, "notification").mockImplementation(async (msg) => void notifications.push(msg))
  const inflight = new Set<string>()
  spyOn(server.session, "isInflight").mockImplementation((invocationId: string) => inflight.has(invocationId))
  const deliver = async (invocationId: string, sealed = false) => {
    await internals.deliverToClaude({
      invocationId,
      streamId: "stream_turn",
      rootStreamId: "stream_root",
      sourceMessageId: `msg_${invocationId}`,
      content: "Do the thing",
      messageText: "Do the thing",
      attachments: [],
      sealed,
    })
    inflight.add(invocationId)
    notifications.length = 0
  }
  return { server, internals, notifications, inflight, deliver }
}

function permissionServer(decision?: { outcome?: DecisionOutcome; error?: Error }) {
  const { server, internals, notifications, inflight, deliver } = stubbedTurnServer({
    ...makeConfig(),
    permissionRelay: true,
  })
  const invocationPosts: Array<{
    invocationId: string
    body: { content: string; metadata?: Record<string, unknown> }
  }> = []
  const streamPosts: Array<{ streamId: string; body: { content: string; metadata?: Record<string, unknown> } }> = []
  const invocationPostSpy = spyOn(server.session, "postToInvocation").mockImplementation(
    async (invocationId: string, body: { content: string; metadata?: Record<string, unknown> }) =>
      void invocationPosts.push({ invocationId, body })
  )
  spyOn(server.session, "postToStream").mockImplementation(
    async (streamId: string, body: { content: string; metadata?: Record<string, unknown> }) =>
      void streamPosts.push({ streamId, body })
  )
  spyOn(server.session, "keepAlive").mockImplementation(() => {})
  spyOn(server.session, "reply").mockImplementation(async (invocationId: string) => {
    inflight.delete(invocationId)
    return { ok: true, message: "posted", closedTurn: true }
  })
  const decisionRequests: Array<{ input: DecisionRequestInput }> = []
  const requestDecisionSpy = spyOn(server.session, "requestDecision").mockImplementation(
    async (input: DecisionRequestInput) => {
      decisionRequests.push({ input })
      if (decision?.error) throw decision.error
      return decision?.outcome ?? RESOLVED_ALLOW
    }
  )
  ;(server.session as unknown as { link?: { rootStreamId: string } }).link = { rootStreamId: "stream_root" }
  return {
    server,
    internals,
    notifications,
    invocationPosts,
    streamPosts,
    invocationPostSpy,
    decisionRequests,
    requestDecisionSpy,
    deliver,
  }
}

const DECISION: DecisionRequest = {
  id: "dreq_1",
  workspaceId: "ws_1",
  streamId: "stream_turn",
  status: "resolved",
  title: "Run `Bash`?",
  options: [],
  allowNote: true,
  version: 2,
}

const RESOLVED_ALLOW: DecisionOutcome = {
  status: "resolved",
  optionId: "allow",
  note: null,
  decision: { ...DECISION, resolution: { optionId: "allow" } },
}

const PERMISSION = {
  request_id: "krjtt",
  tool_name: "Bash",
  description: "Run a command",
  input_preview: '{"command":"bun run test","description":"Run the unit tests"}',
}

describe("ChannelServer turn delivery", () => {
  test("should begin the transcript window before pushing the turn content when a turn is delivered", async () => {
    const { internals } = stubbedTurnServer(makeConfig())
    const order: string[] = []
    const tracer = internals.tracer as unknown as { beginTurn: (invocationId: string) => void }
    spyOn(tracer, "beginTurn").mockImplementation((invocationId: string) => void order.push(`begin:${invocationId}`))
    spyOn(internals.mcp, "notification").mockImplementation(async (msg) => void order.push(`notify:${msg.method}`))

    await internals.deliverToClaude({
      invocationId: "binv_order",
      streamId: "stream_turn",
      rootStreamId: "stream_root",
      sourceMessageId: "msg_binv_order",
      content: "Do the thing",
      messageText: "Do the thing",
      attachments: [],
      sealed: false,
    })

    expect(order).toEqual(["begin:binv_order", "notify:notifications/claude/channel"])
  })
})

describe("ChannelServer permission decisions", () => {
  test("opens a decision card for the delivered turn and answers Claude Code with the verdict", async () => {
    const { server, internals, notifications, decisionRequests, deliver } = permissionServer()
    await deliver("binv_turn")
    await internals.handlePermissionRequest(PERMISSION)

    expect(decisionRequests[0]?.input).toEqual({
      title: "Run `Bash`?",
      body: "Run a command\n\n```sh\nbun run test\n```",
      options: [
        { id: "allow", label: "Allow", tone: "primary" },
        { id: "deny", label: "Deny", tone: "destructive" },
      ],
      allowNote: true,
      externalRef: "krjtt",
      expiresInMs: makeConfig().idleTimeoutMs,
      invocationId: "binv_turn",
    })
    expect(notifications).toEqual([
      { method: "notifications/claude/channel/permission", params: { request_id: "krjtt", behavior: "allow" } },
    ])
    await server.shutdown()
  })

  test("a cancelled or expired card denies the tool call", async () => {
    for (const status of ["cancelled", "expired"] as const) {
      const { server, internals, notifications } = permissionServer({
        outcome: { status, decision: { ...DECISION, status } },
      })
      await internals.handlePermissionRequest(PERMISSION)
      expect(notifications).toEqual([
        { method: "notifications/claude/channel/permission", params: { request_id: "krjtt", behavior: "deny" } },
      ])
      await server.shutdown()
    }
  })

  test("a sealed turn keeps the approval in the terminal and says so on the stream", async () => {
    const { server, internals, notifications, invocationPosts, requestDecisionSpy, deliver } = permissionServer()
    await deliver("binv_sealed", true)
    await internals.handlePermissionRequest(PERMISSION)

    expect(requestDecisionSpy).not.toHaveBeenCalled()
    expect(notifications).toEqual([])
    expect(invocationPosts[0]?.invocationId).toBe("binv_sealed")
    expect(invocationPosts[0]?.body.content).toContain("Answer it in the terminal")
    expect(invocationPosts[0]?.body.metadata?.["cc.channel.permissionRequest"]).toBe("krjtt")
    await server.shutdown()
  })
})

describe("stop hooks", () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "threa-stop-hooks-"))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const turnLine = (invocationId: string) =>
    `{"type":"user","message":{"content":"<channel invocation_id=\\"${invocationId}\\">Do the thing</channel>"}}`
  const queueLine = (operation: string, content?: string) =>
    JSON.stringify({ type: "queue-operation", operation, timestamp: "2026-10-15T08:00:00.000Z", content })

  async function hookServer() {
    const socketPath = join(dir, "session.sock")
    const listener = await StopHookListener.listen(socketPath, () => {})
    const { server, internals, inflight, deliver: deliverTurn } = stubbedTurnServer(makeConfig(), listener)
    const calls: Array<{ method: string; invocationId: string; text?: string }> = []
    spyOn(server.session, "sendInterim").mockImplementation(async (invocationId: string, text: string) => {
      calls.push({ method: "sendInterim", invocationId, text })
      return { ok: true, message: "sent" }
    })
    for (const method of ["reply", "endTurn"] as const) {
      spyOn(server.session, method).mockImplementation(async (invocationId: string, text?: string) => {
        calls.push({ method, invocationId, text })
        inflight.delete(invocationId)
        return { ok: true, message: "sent", closedTurn: true as const }
      })
    }
    const tracerEnds: string[] = []
    spyOn(internals.tracer, "endTurn").mockImplementation((invocationId: string) => void tracerEnds.push(invocationId))
    const transcript = join(dir, "transcript.jsonl")
    const deliver = async (invocationId: string) => {
      await deliverTurn(invocationId)
      writeFileSync(transcript, `${turnLine(invocationId)}\n`)
    }
    return { server, internals, socketPath, calls, tracerEnds, inflight, transcript, deliver }
  }

  test("a forwarded Stop closes the turn with Claude's last message and ends its trace", async () => {
    const { server, socketPath, calls, tracerEnds, transcript, deliver } = await hookServer()
    await deliver("binv_turn")

    const hook = Bun.spawn(["bun", join(import.meta.dir, "stop-hook-forwarder.ts"), socketPath], {
      stdin: new Blob([
        JSON.stringify({ hook_event_name: "Stop", transcript_path: transcript, last_assistant_message: "Done." }),
      ]),
      stdout: "pipe",
    })
    const exitCode = await hook.exited
    for (let i = 0; i < 100 && calls.length === 0; i++) await flush()

    expect({ exitCode, stdout: await new Response(hook.stdout).text(), calls, tracerEnds }).toEqual({
      exitCode: 0,
      stdout: "",
      calls: [{ method: "endTurn", invocationId: "binv_turn", text: "Done." }],
      tracerEnds: ["binv_turn"],
    })
    await server.shutdown()
  })

  test("a StopFailure closes the turn with the error", async () => {
    const { server, calls, transcript, deliver } = await hookServer()
    await deliver("binv_turn")

    await server.handleStopSignal({
      event: "StopFailure",
      transcriptPath: transcript,
      error: "invalid_request",
      message: "Prompt is too long",
    })

    expect(calls).toEqual([
      {
        method: "reply",
        invocationId: "binv_turn",
        text: "⚠️ Claude Code stopped with an error before finishing this turn: invalid_request: Prompt is too long",
      },
    ])
    await server.shutdown()
  })

  test("a quota StopFailure goes to carry-on instead of closing the turn", async () => {
    const { server, internals, calls, transcript, deliver } = await hookServer()
    const apiErrors: Array<{ invocationId: string; text: string }> = []
    await deliver("binv_turn")
    internals.carryOn = {
      onApiError: (invocationId, text) => (apiErrors.push({ invocationId, text }), true),
      onTurnClosed: () => {},
      stop: () => {},
    }

    await server.handleStopSignal({
      event: "StopFailure",
      transcriptPath: transcript,
      error: "rate_limit",
      message: "You've hit your limit · resets 3pm",
    })

    expect({ calls, apiErrors }).toEqual({
      calls: [],
      apiErrors: [{ invocationId: "binv_turn", text: "You've hit your limit · resets 3pm" }],
    })
    await server.shutdown()
  })

  test("a Stop while Claude holds queued input posts that turn's answer and leaves the invocation open", async () => {
    const { server, calls, transcript, deliver } = await hookServer()
    await deliver("binv_turn")
    writeFileSync(
      transcript,
      [
        queueLine("enqueue", '<channel invocation_id="binv_turn">'),
        queueLine("dequeue"),
        turnLine("binv_turn"),
        queueLine("enqueue", "[Steer from the Threa scratchpad — fold into the current work]\nalso check the docs"),
      ].join("\n") + "\n"
    )

    await server.handleStopSignal({ event: "Stop", transcriptPath: transcript, lastAssistantMessage: "Done." })

    expect(calls).toEqual([{ method: "sendInterim", invocationId: "binv_turn", text: "Done." }])
    await server.shutdown()
  })
})

describe("ChannelServer steering", () => {
  let dir: string
  const saved = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "threa-steer-"))
    process.env.TMUX = "/tmp/tmux-1/default,1,0"
    process.env.TMUX_PANE = "%1"
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  const steerOf = (server: ChannelServer) =>
    (
      server.session as unknown as {
        delegate: { sessionControl: { steer?: (text: string, streamId: string) => Promise<boolean> } }
      }
    ).delegate.sessionControl.steer

  test("a session launched without the Stop hook offers no steer; messages wait for the next turn", async () => {
    const { server } = stubbedTurnServer(makeConfig())
    try {
      expect(steerOf(server)).toBeUndefined()
    } finally {
      await server.shutdown()
    }
  })
})
