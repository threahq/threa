import { readCommandClaim, readHarnessLinks, type SpawnRuntimeOption } from "@threahq/harness-client"
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import threaRemote, { __testing } from "./threa-remote"
import { invocation, type TestInvocation } from "./threa-remote.test-helpers"

process.env.THREA_HARNESS_LINKS_DIR = mkdtempSync(join(tmpdir(), "harness-links-test-"))
delete process.env.THREA_EXPECTED_ROOT_STREAM_ID

const SPAWN_RUNTIMES: SpawnRuntimeOption[] = [
  { value: "claude", label: "Claude Code", installed: true, description: "/usr/local/bin/claude" },
  { value: "pi", label: "Pi", installed: true, description: "/usr/local/bin/pi" },
]
const PI_ONLY: SpawnRuntimeOption[] = [
  {
    value: "claude",
    label: "Claude Code",
    thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
    installed: false,
  },
  { value: "pi", label: "Pi", installed: true, description: "/usr/local/bin/pi" },
]

let testStorageDirectory: string
let expectedRootStreamId: string | undefined

beforeEach(async () => {
  expectedRootStreamId = process.env.THREA_EXPECTED_ROOT_STREAM_ID
  delete process.env.THREA_EXPECTED_ROOT_STREAM_ID
  await __testing.resetRuntimeForTesting()
  testStorageDirectory = mkdtempSync(join(tmpdir(), "pi-remote-test-"))
  await __testing.setStorageDirectoryForTesting(testStorageDirectory)
})

afterEach(async () => {
  await __testing.resetRuntimeForTesting()
  rmSync(testStorageDirectory, { recursive: true, force: true })
  if (expectedRootStreamId === undefined) delete process.env.THREA_EXPECTED_ROOT_STREAM_ID
  else process.env.THREA_EXPECTED_ROOT_STREAM_ID = expectedRootStreamId
})

describe("Pi remote trace safety", () => {
  test("omits sensitive bash command arguments from tool_call traces", () => {
    const trace = __testing.formatToolCallTrace({
      toolName: "bash",
      toolCallId: "call_1",
      input: { command: "cat .env && curl -H 'Authorization: Bearer sk-test-secret-token' https://example.com" },
    } as never)

    expect(trace).toContain("Shell command omitted for safety")
    expect(trace).not.toContain("cat .env")
    expect(trace).not.toContain("sk-test-secret-token")
    expect(__testing.describeToolCall({ toolName: "bash", toolCallId: "call_1", input: {} } as never)).toBe(
      "Running shell command…"
    )
  })

  test("omits tool result bodies while preserving output size telemetry", () => {
    const trace = __testing.formatToolResultTrace({
      toolName: "bash",
      toolCallId: "call_1",
      isError: false,
      content: "DATABASE_URL=postgres://user:password@example.test/db\nOPENAI_API_KEY=sk-test-secret-token",
    } as never)

    expect(trace).toContain("Tool output omitted for safety")
    expect(trace).toContain("characters across 2 lines")
    expect(trace).not.toContain("DATABASE_URL")
    expect(trace).not.toContain("sk-test-secret-token")
  })

  test("includes the Pi session id when claiming invocations", () => {
    expect(__testing.buildClaimInvocationPayload("pi-host-123", "pi-session-abc")).toMatchObject({
      runtimeKind: "pi-local",
      instanceId: "pi-host-123",
      runtimeSessionId: "pi-session-abc",
      supportedCapabilities: ["active-scratchpad", "mentionable", "reaction"],
      claimTtlSeconds: 120,
    })
    expect(
      __testing.buildClaimInvocationPayload("pi-host-123", "pi-session-abc", { includeSessionControl: true })
    ).toMatchObject({
      supportedCapabilities: ["active-scratchpad", "mentionable", "reaction", "session-control"],
    })
    expect(
      __testing.buildClaimInvocationPayload("pi-host-123", "pi-session-abc", {
        includeSessionControl: true,
        includeQueuedMessage: true,
      })
    ).toMatchObject({
      supportedCapabilities: ["active-scratchpad", "mentionable", "reaction", "queued-message", "session-control"],
    })
  })

  test("parses session-control commands from prompt markdown", () => {
    expect(__testing.parseSessionControlCommand("/model ")).toEqual({ name: "model", args: "" })
    expect(__testing.parseSessionControlCommand("/model anthropic/claude-sonnet-4-6")).toEqual({
      name: "model",
      args: "anthropic/claude-sonnet-4-6",
    })
    expect(__testing.parseSessionControlCommand("  /thinking high  ")).toEqual({ name: "thinking", args: "high" })
    expect(__testing.parseSessionControlCommand("/shell echo hello")).toEqual({ name: "shell", args: "echo hello" })
    expect(__testing.parseSessionControlCommand("/stop")).toEqual({ name: "stop", args: "" })
    expect(__testing.parseSessionControlCommand("/kick")).toEqual({ name: "kick", args: "" })
  })

  test("leaves the source message out of the stream context so its text ships once", () => {
    const messages = [
      {
        id: "msg_1",
        authorType: "user",
        authorDisplayName: "Kris",
        sequence: "1",
        content: "earlier note",
        createdAt: "2026-08-30T10:00:00.000Z",
      },
      {
        id: "msg_2",
        authorType: "bot",
        authorDisplayName: "Pi",
        sequence: "2",
        content: "earlier answer",
        createdAt: "2026-08-30T10:01:00.000Z",
      },
      {
        id: "msg_3",
        authorType: "user",
        authorDisplayName: "Kris",
        sequence: "3",
        content: "run the migration",
        createdAt: "2026-08-30T10:02:00.000Z",
      },
    ]

    const context = __testing.formatInvocationContext(messages as never, "msg_3", new Map())

    expect(context).toBe(
      [
        "Recent Threa stream context (oldest first):",
        "- Kris (msg_1): earlier note",
        "- Pi (msg_2): earlier answer",
      ].join("\n")
    )
    expect(context).not.toContain("run the migration")
  })

  test("forwards model provider errors instead of closing the turn as silent", () => {
    const limitMessage = "Error: You have hit your ChatGPT usage limit (plus plan). Try again in ~139 min."

    expect(__testing.resolveFinalText({ error: limitMessage }, { assistantTexts: [], otherTexts: [] })).toBe(
      limitMessage
    )
    expect(
      __testing.resolveFinalText({ error: { message: limitMessage } }, { assistantTexts: [], otherTexts: [] })
    ).toBe(limitMessage)
  })

  test("uses only the last assistant message as the reply, not the concatenated narration", () => {
    expect(
      __testing.resolveFinalText(
        {},
        {
          assistantTexts: [
            "I'll rebase the PR worktree onto fresh origin/main.",
            "Rebase completed cleanly and force-pushed with lease.",
            "Done.\n- Rebased onto b328a444\n- CI is green",
          ],
          otherTexts: [],
        }
      )
    ).toBe("Done.\n- Rebased onto b328a444\n- CI is green")
  })

  test("surfaces a model error carried on an errored assistant message", () => {
    const messages = [
      { role: "user", content: "Hi" },
      {
        role: "assistant",
        content: [],
        stopReason: "error",
        errorMessage: "502 status code (no body)",
        provider: "opencode-go",
        model: "deepseek-v4-flash",
      },
    ]
    expect(__testing.resolveFinalText({ messages }, { assistantTexts: [], otherTexts: [] })).toBe(
      "⚠️ Model call failed (opencode-go/deepseek-v4-flash): 502 status code (no body). Try /model to switch models."
    )
  })

  test("should post the final text, not the error, when an errored assistant message is followed by a successful one", () => {
    const messages = [
      { role: "user", content: "Hi" },
      { role: "assistant", content: [], stopReason: "error", errorMessage: "502 status code (no body)" },
      { role: "assistant", content: [{ type: "text", text: "Recovered answer." }], stopReason: "stop" },
    ]
    expect(__testing.resolveFinalText({ messages }, { assistantTexts: ["Recovered answer."], otherTexts: [] })).toBe(
      "Recovered answer."
    )
  })

  test("parses pasted self-configuration JSON", () => {
    expect(
      __testing.parseConfigPatch(`{
        "baseUrl": " https://app.threa.io/ ",
        "workspaceId": " ws_123 ",
        "apiKey": " threa_bk_test ",
        "pollMs": 1500,
        "defaultDisplayName": " Local Pi ",
        "defaultLabel": " Pi remote ",
        "traceMode": "commands"
      }`)
    ).toEqual({
      baseUrl: "https://app.threa.io/",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      pollMs: 1500,
      defaultDisplayName: "Local Pi",
      defaultLabel: "Pi remote",
      traceMode: "commands",
    })
  })
})

describe("instanceIdForRemoteCreate", () => {
  test("reuses a supervised launch identity across attempts and keeps inherited or manual sessions independent", () => {
    const savedInstanceId = process.env.THREA_INSTANCE_ID
    const savedRuntimeSessionId = process.env.THREA_RUNTIME_SESSION_ID
    try {
      process.env.THREA_INSTANCE_ID = "pi-launch-instance"
      process.env.THREA_RUNTIME_SESSION_ID = "runtime-launch"
      expect([
        __testing.instanceIdForRemoteCreate("runtime-launch"),
        __testing.instanceIdForRemoteCreate("runtime-launch"),
      ]).toEqual(["pi-launch-instance", "pi-launch-instance"])

      expect(__testing.instanceIdForRemoteCreate("runtime-child")).not.toBe(
        __testing.instanceIdForRemoteCreate("runtime-child")
      )

      delete process.env.THREA_INSTANCE_ID
      delete process.env.THREA_RUNTIME_SESSION_ID
      expect(__testing.instanceIdForRemoteCreate("runtime-manual")).not.toBe(
        __testing.instanceIdForRemoteCreate("runtime-manual")
      )

      process.env.THREA_INSTANCE_ID = "pi.invalid"
      process.env.THREA_RUNTIME_SESSION_ID = "runtime-invalid"
      expect(() => __testing.instanceIdForRemoteCreate("runtime-invalid")).toThrow("THREA_INSTANCE_ID")
    } finally {
      if (savedInstanceId === undefined) delete process.env.THREA_INSTANCE_ID
      else process.env.THREA_INSTANCE_ID = savedInstanceId
      if (savedRuntimeSessionId === undefined) delete process.env.THREA_RUNTIME_SESSION_ID
      else process.env.THREA_RUNTIME_SESSION_ID = savedRuntimeSessionId
    }
  })
})

describe("migrateInstanceId", () => {
  test("rewrites a dotted macOS-hostname id without losing the random suffix", () => {
    expect(__testing.migrateInstanceId("pi-kristoffers-mbp.lan-249fae79")).toBe("pi-kristoffers-mbp-lan-249fae79")
  })
})

describe("formatShellResult", () => {
  const baseResult = {
    stdout: "",
    stderr: "",
    stdoutTruncated: false,
    stderrTruncated: false,
    exitCode: 0,
    signal: null,
    timedOut: false,
    elapsedMs: 142,
    spawnError: null,
  }

  test("reports timeout instead of exit code when the command was killed by the watchdog", () => {
    const body = __testing.formatShellResult("sleep 999", {
      ...baseResult,
      stdout: "",
      exitCode: null,
      signal: "SIGTERM",
      timedOut: true,
      elapsedMs: __testing.SHELL_TIMEOUT_MS,
    })
    expect(body).toContain("timed out after")
    expect(body).not.toContain("exit 0")
  })
})

describe("execShellCommand", () => {
  test("escalates SIGTERM to SIGKILL when the child traps and ignores SIGTERM", async () => {
    const result = await __testing.execShellCommand("trap '' TERM; sleep 5", process.cwd(), {
      timeoutMs: 150,
      sigkillGraceMs: 250,
    })
    expect(result.timedOut).toBe(true)
    expect(result.signal).toBe("SIGKILL")
    expect(result.elapsedMs).toBeLessThan(2_000)
  })
})

describe("buildPersistedConfig", () => {
  test("preserves hand-edited top-level fields from on-disk config not present in memory", () => {
    const result = __testing.buildPersistedConfig(
      {
        baseUrl: "https://app.threa.io",
        workspaceId: "ws_123",
        apiKey: "threa_bk_test",
        linkedSessions: {
          session_a: {
            linkId: "a",
            rootStreamId: "s1",
            activeStreamId: "s1",
            runtimeSessionId: "rs1",
            streamUrlPath: "/s1",
          },
        },
      } as never,
      {
        defaultLabel: "coding",
        pollMs: 5000,
      } as never
    )
    expect(result).toMatchObject({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      defaultLabel: "coding",
      pollMs: 5000,
      linkedSessions: { session_a: { linkId: "a" } },
    })
  })
})

describe("completeInvocationWithSummary", () => {
  test("closes a control command with its account and posts no message", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
    })
    const posts: Array<{ url: string; body: Record<string, unknown> }> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      posts.push({ url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> })
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)
    try {
      const closed = await __testing.completeInvocationWithSummary(
        invocation("binv_summary") as never,
        "Thinking level changed: `low` → `high`"
      )
      const complete = posts.find((post) => post.url.endsWith("/bot-invocations/binv_summary/complete"))
      expect({ closed, body: complete?.body }).toEqual({
        closed: true,
        body: {
          instanceId: "pi-matrix",
          claimToken: "claim_binv_summary",
          sourceRevision: 1,
          summary: "Thinking level changed: `low` → `high`",
          metadata: {
            "pi.remote.invocationId": "binv_summary",
            "pi.remote.instanceId": "pi-matrix",
            "pi.remote.sessionControl": "true",
          },
        },
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("Pi reload session control", () => {
  test("completes the control claim then queues reload through a command context", async () => {
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>()
    const followUps: Array<{ text: string; options: unknown }> = []
    const pi = {
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> }) =>
        commands.set(name, options),
      on: () => {},
      sendUserMessage: (text: string, options: unknown) => followUps.push({ text, options }),
    }
    threaRemote(pi as never)
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
    })
    const writes: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      writes.push(String(input))
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)
    const notices: string[] = []
    const eventContext = {
      isIdle: () => true,
      cwd: "/tmp",
      sessionManager: { getSessionId: () => "runtime_reload_control" },
      modelRegistry: { getAvailable: () => [] },
      ui: { notify: (text: string) => void notices.push(text), setStatus: () => {} },
    }

    try {
      __testing.setReloadWatchdogMsForTesting(120)
      await __testing.runReloadCommand(
        pi as never,
        {
          id: "binv_reload_control",
          activeStreamId: "stream_1",
          sourceMessageId: "msg_1",
          promptMarkdown: "/reload",
          claimToken: "claim_reload_control",
          claimedInstanceId: "pi-test",
          claimExpiresAt: null,
        } as never,
        eventContext as never
      )

      expect(writes.some((url) => url.endsWith("/bot-invocations/binv_reload_control/complete"))).toBe(true)
      expect(followUps).toEqual([{ text: "/threa-remote-reload", options: { deliverAs: "followUp" } }])
      expect(__testing.reloadPending()).toBe(true)

      let reloads = 0
      await commands.get("threa-remote-reload")!.handler("", {
        reload: async () => {
          reloads++
        },
      })
      expect(reloads).toBe(1)
      expect(__testing.reloadPending()).toBe(false)

      await __testing.runReloadCommand(
        pi as never,
        {
          id: "binv_reload_undispatched",
          activeStreamId: "stream_1",
          sourceMessageId: "msg_2",
          promptMarkdown: "/reload",
          claimToken: "claim_reload_undispatched",
          claimedInstanceId: "pi-test",
          claimExpiresAt: null,
        } as never,
        eventContext as never
      )
      expect(__testing.reloadPending()).toBe(true)
      await Bun.sleep(220)
      expect(__testing.reloadPending()).toBe(false)
      expect(notices.some((text) => text.includes("was not dispatched"))).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("Pi reconnect session control", () => {
  const invocation = {
    id: "binv_reconnect",
    claimToken: "claim",
    claimedInstanceId: "pi-instance",
    rootStreamId: "stream-root-exact",
    sourceMessageId: "msg_slash_spawn",
  } as never
  const context = (idle: boolean) =>
    ({
      sessionManager: { getSessionId: () => "runtime-exact" },
      modelRegistry: { getAvailable: () => [] },
      isIdle: () => idle,
    }) as never

  beforeEach(() => {
    process.env.TMUX_PANE = "%9"
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: {
        "runtime-exact": {
          enabled: true,
          instanceId: "pi-instance",
          runtimeSessionId: "runtime-exact",
          rootStreamId: "stream-root-exact",
          activeStreamId: "stream-root-exact",
          streamUrlPath: "/streams/stream-root-exact",
        },
      },
    })
  })

  afterEach(() => {
    delete process.env.TMUX_PANE
    __testing.clearPendingForTesting()
    __testing.setConfigForTesting(undefined)
  })

  test("uses exact routing, gates start on ack, preserves force, and stays nonaccepting", async () => {
    for (const force of [false, true]) {
      const prepared: unknown[][] = []
      let started = false
      await __testing.runReconnectCommand(invocation, force ? "--force" : "", context(true), {
        available: () => true,
        prepare: (...args: unknown[]) => {
          prepared.push(args)
          return () => {
            started = true
          }
        },
        complete: async () => true,
        heartbeat: async () => undefined,
      } as never)
      expect({ prepared, started, guarded: __testing.reconnectPending() }).toEqual({
        prepared: [["runtime-exact", "stream-root-exact", { force }]],
        started: true,
        guarded: true,
      })
      expect(await __testing.claimNextInvocation(context(true))).toBeNull()
      __testing.clearPendingForTesting()
    }
  })

  test("advertises and sends an allowed key only for the exact link using Pi's PID", async () => {
    const commands = __testing.buildRuntimeCapabilities(
      context(true),
      () => true,
      () => SPAWN_RUNTIMES
    ).sessionControlCommands as string[]
    expect(commands).toContain("key")

    const sent: unknown[][] = []
    const messages: string[] = []
    await __testing.runKeyCommand(invocation, "ctrl-u", context(true), {
      send: (...args: unknown[]) => sent.push(args),
      complete: async (_invocation: unknown, message: string | undefined) => {
        messages.push(message)
        return true
      },
    } as never)
    expect({ sent, messages }).toEqual({
      sent: [["ctrl-u", process.pid]],
      messages: ["Sent `ctrl-u` to the linked Pi session."],
    })

    delete process.env.TMUX_PANE
    expect(
      __testing.buildRuntimeCapabilities(
        context(true),
        () => true,
        () => SPAWN_RUNTIMES
      ).sessionControlCommands as string[]
    ).not.toContain("key")
  })

  test("real plaintext completion finishes before start and completion failure prevents start", async () => {
    for (const completeOk of [true, false]) {
      const order: string[] = []
      const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = String(input)
        order.push(url.includes("/complete") ? "complete" : "trace")
        return new Response(JSON.stringify({ data: {} }), {
          status: url.includes("/complete") && !completeOk ? 500 : 200,
          headers: { "content-type": "application/json" },
        })
      })
      const reconnect = __testing.runReconnectCommand(invocation, "", context(true), {
        available: () => true,
        prepare: () => () => order.push("start"),
        complete: __testing.completeInvocationWithMarkdown,
        heartbeat: async () => undefined,
      } as never)
      if (completeOk) await expect(reconnect).resolves.toBeUndefined()
      else await expect(reconnect).rejects.toThrow("500")
      expect(order.filter((step) => step !== "trace")).toEqual(completeOk ? ["complete", "start"] : ["complete"])
      fetchSpy.mockRestore()
      __testing.clearPendingForTesting()
    }
  })

  test("force bypasses only local busy state and never an owned Threa invocation", async () => {
    const messages: string[] = []
    let prepared = 0
    const deps = {
      available: () => true,
      prepare: () => {
        prepared++
        return () => {}
      },
      complete: async (_invocation: unknown, message: string | undefined) => {
        messages.push(`completed: ${message}`)
        return true
      },
      fail: async (_invocation: unknown, message: string) => {
        messages.push(`failed: ${message}`)
      },
      heartbeat: async () => undefined,
    } as never
    await __testing.runReconnectCommand(invocation, "", context(false), deps)
    await __testing.runReconnectCommand(invocation, "--force", context(false), deps)
    __testing.clearPendingForTesting()
    __testing.beginPendingInvocation({ id: "binv_owned", claimToken: "owned" } as never)
    await __testing.runReconnectCommand(invocation, "--force", context(false), deps)
    expect({ messages, prepared }).toEqual({
      messages: [
        "failed: Pi is busy; retry when idle or use `/reconnect --force`.",
        "completed: Reconnect accepted; resuming the linked Pi session.",
        "failed: A Threa invocation is still running; use `/stop` before reconnecting.",
      ],
      prepared: 1,
    })
  })
})

describe("Pi clear session control", () => {
  const invocation = {
    id: "binv_clear",
    claimToken: "claim",
    claimedInstanceId: "pi-instance",
    rootStreamId: "stream-root-exact",
    sourceMessageId: "msg_slash_spawn",
  } as never
  const context = (idle: boolean) =>
    ({
      sessionManager: { getSessionId: () => "runtime-exact" },
      modelRegistry: { getAvailable: () => [] },
      isIdle: () => idle,
    }) as never
  const linkedConfig = (link: Record<string, unknown>) => ({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_123",
    apiKey: "threa_bk_test",
    linkedSessions: { "runtime-exact": link },
  })
  const validLink = {
    enabled: true,
    instanceId: "pi-instance",
    runtimeSessionId: "runtime-exact",
    rootStreamId: "stream-root-exact",
    activeStreamId: "stream-root-exact",
    streamUrlPath: "/streams/stream-root-exact",
  }

  beforeEach(() => {
    process.env.TMUX_PANE = "%9"
    __testing.setConfigForTesting(linkedConfig(validLink) as never)
  })

  afterEach(() => {
    delete process.env.TMUX_PANE
    __testing.clearPendingForTesting()
    __testing.setConfigForTesting(undefined)
  })

  test("routes by runtime session alone, starts only after the ack, and stays nonaccepting", async () => {
    for (const force of [false, true]) {
      const prepared: unknown[][] = []
      const order: string[] = []
      await __testing.runClearCommand(invocation, force ? "--force" : "", context(true), {
        available: () => true,
        prepare: (...args: unknown[]) => {
          prepared.push(args)
          return () => order.push("start")
        },
        complete: async () => {
          order.push("complete")
          return true
        },
        heartbeat: async () => undefined,
      } as never)
      expect({ prepared, order, guarded: __testing.reconnectPending() }).toEqual({
        prepared: [["runtime-exact"]],
        order: ["complete", "start"],
        guarded: true,
      })
      expect(await __testing.claimNextInvocation(context(true))).toBeNull()
      __testing.clearPendingForTesting()
    }
  })
})

describe("Pi spawn and done session control", () => {
  const invocation = {
    id: "binv_spawn",
    claimToken: "claim",
    claimedInstanceId: "pi-instance",
    rootStreamId: "stream-root-exact",
    sourceMessageId: "msg_slash_spawn",
  } as never
  const context = (idle: boolean) =>
    ({
      sessionManager: { getSessionId: () => "runtime-exact" },
      modelRegistry: { getAvailable: () => [] },
      isIdle: () => idle,
    }) as never
  const linkedConfig = (link: Record<string, unknown>) => ({
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_123",
    apiKey: "threa_bk_test",
    linkedSessions: { "runtime-exact": link },
  })
  const deskLink = {
    enabled: true,
    instanceId: "pi-instance",
    runtimeSessionId: "runtime-exact",
    rootStreamId: "stream-root-exact",
    activeStreamId: "stream-root-exact",
    streamUrlPath: "/streams/stream-root-exact",
  }
  const threadLink = { ...deskLink, activeStreamId: "stream-thread-exact" }

  beforeEach(() => {
    process.env.TMUX_PANE = "%9"
    __testing.setConfigForTesting(linkedConfig(deskLink) as never)
  })

  afterEach(() => {
    delete process.env.TMUX_PANE
    __testing.clearPendingForTesting()
    __testing.setConfigForTesting(undefined)
  })

  test("anchors the spawn on the /spawn message, briefs harnessd with the prompt, and hands over its claim", async () => {
    const prepared: Array<Record<string, unknown>> = []
    let claim: unknown
    let started = false
    await __testing.runSpawnCommand(invocation, "claude fix the parser\nLook at parser.ts\nand fix it", context(true), {
      available: () => true,
      prepare: (spec: Record<string, unknown>) => {
        prepared.push(spec)
        claim = readCommandClaim(spec.claimFile as string)
        return () => {
          started = true
        }
      },
      spawnRuntimes: () => SPAWN_RUNTIMES,
    } as never)

    const briefFile = prepared[0]?.briefFile as string | undefined
    const brief = briefFile ? readFileSync(briefFile, "utf8") : undefined
    if (briefFile) unlinkSync(briefFile)
    expect({ spec: { ...prepared[0], briefFile: undefined, claimFile: undefined }, brief, claim, started }).toEqual({
      spec: {
        runtime: "claude",
        name: "fix the parser",
        rootStreamId: "stream-root-exact",
        anchorId: "msg_slash_spawn",
        briefFile: undefined,
        claimFile: undefined,
      },
      brief: "Look at parser.ts\nand fix it",
      claim: {
        runtime: "pi",
        workspaceId: "ws_123",
        invocationId: "binv_spawn",
        instanceId: "pi-instance",
        claimToken: "claim",
      },
      started: true,
    })
  })

  test("refuses a runtime this machine lacks without launching or writing a brief", async () => {
    const messages: string[] = []
    let prepared = 0
    await __testing.runSpawnCommand(invocation, "claude fix the parser\nLook at parser.ts", context(true), {
      available: () => true,
      prepare: () => {
        prepared++
        return () => undefined
      },
      fail: async (_invocation: unknown, message: string) => {
        messages.push(message)
      },
      spawnRuntimes: () => PI_ONLY,
    } as never)
    expect({ messages, prepared }).toEqual({
      messages: ["`claude` is not installed on this machine. Installed: pi."],
      prepared: 0,
    })
  })

  test("a launch failure throws and removes the brief and claim it wrote", async () => {
    let briefFile: string | undefined
    let claimFile: string | undefined
    await expect(
      __testing.runSpawnCommand(invocation, "pi broken\nfix the thing", context(true), {
        available: () => true,
        prepare: (spec: Record<string, unknown>) => {
          briefFile = spec.briefFile as string
          claimFile = spec.claimFile as string
          return () => {
            throw new Error("harnessd missing")
          }
        },
        spawnRuntimes: () => SPAWN_RUNTIMES,
      } as never)
    ).rejects.toThrow("Spawn launch failed: harnessd missing")
    expect({
      wrote: { brief: Boolean(briefFile), claim: Boolean(claimFile) },
      left: { brief: existsSync(briefFile ?? ""), claim: existsSync(claimFile ?? "") },
    }).toEqual({
      wrote: { brief: true, claim: true },
      left: { brief: false, claim: false },
    })
  })

  test("winds a thread session down through harnessd with the command's claim, and refuses on the desk", async () => {
    __testing.setConfigForTesting(linkedConfig(threadLink) as never)
    const prepared: unknown[] = []
    const order: string[] = []
    const messages: string[] = []
    const deps = (record: string[]) =>
      ({
        available: () => true,
        prepare: (runtimeSessionId: string, rootStreamId: string, options: { claimFile?: string }) => {
          prepared.push({ runtimeSessionId, rootStreamId, claim: readCommandClaim(options.claimFile ?? "") })
          return () => order.push("start")
        },
        complete: async (_invocation: unknown, message: string) => {
          order.push("complete")
          record.push(message)
          return true
        },
        fail: async (_invocation: unknown, message: string) => {
          order.push("fail")
          record.push(message)
        },
        heartbeat: async () => undefined,
      }) as never
    await __testing.runDoneCommand(invocation, "", context(true), deps(messages))
    __testing.clearPendingForTesting()
    await __testing.runDoneCommand(invocation, "extra", context(true), deps(messages))
    __testing.setConfigForTesting(linkedConfig(deskLink) as never)
    await __testing.runDoneCommand(invocation, "", context(true), deps(messages))

    expect({ prepared, order, messages }).toEqual({
      prepared: [
        {
          runtimeSessionId: "runtime-exact",
          rootStreamId: "stream-root-exact",
          claim: {
            runtime: "pi",
            workspaceId: "ws_123",
            invocationId: invocation.id,
            instanceId: "pi-instance",
            claimToken: "claim",
          },
        },
      ],
      order: ["start", "fail", "fail"],
      messages: ["Usage: `/done [--force]`.", "Done is only available inside a thread session."],
    })
  })
})

describe("claim drain serialization", () => {
  afterEach(() => {
    __testing.clearPendingForTesting()
    __testing.setConfigForTesting(undefined)
  })

  test("serializes concurrent callers and reruns after a coalesced wakeup", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let requests = 0
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => {
      requests++
      await gate
      return new Response(JSON.stringify({ data: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    const ctx = {
      sessionManager: { getSessionId: () => "runtime" },
      isIdle: () => true,
      cwd: "/tmp",
    } as never
    const pi = {} as never

    const first = __testing.claimIfIdle(pi, ctx)
    const second = __testing.claimIfIdle(pi, ctx)
    expect(first).toBe(second)
    release()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(requests).toBe(2)
    fetchSpy.mockRestore()
  })

  describe("reaction claims", () => {
    const claimReaction = async (metadata: Record<string, unknown>) => {
      __testing.setConfigForTesting({
        baseUrl: "https://app.threa.io",
        workspaceId: "ws_123",
        apiKey: "threa_bk_test",
        linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
      })
      const failures: Array<{ url: string; body: Record<string, unknown> }> = []
      const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = String(input)
        if (url.endsWith("/claim")) {
          return new Response(
            JSON.stringify({
              data: {
                id: "binv_r",
                activeStreamId: "stream_1",
                sourceMessageId: "msg_9",
                sourceRevision: 1,
                promptMarkdown: "All checks green.",
                claimToken: "claim",
                claimExpiresAt: null,
                trigger: "reaction",
                requiredCapability: "reaction",
                metadata,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          )
        }
        failures.push({ url, body: JSON.parse(String(init?.body)) })
        return new Response(JSON.stringify({ data: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      })
      const ctx = {
        sessionManager: { getSessionId: () => "runtime" },
        isIdle: () => true,
        cwd: "/tmp",
        modelRegistry: { getAvailable: () => [] },
        ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
      } as never
      try {
        return { claimed: await __testing.claimNextInvocation(ctx), failures }
      } finally {
        fetchSpy.mockRestore()
        __testing.setConfigForTesting(undefined)
      }
    }

    test("rewrites the prompt into the rendered reaction turn", async () => {
      const { claimed } = await claimReaction({
        reaction: { events: [{ action: "added", emoji: ":tada:", reactorId: "usr_1", reactorName: "Kris" }] },
      })
      expect(claimed?.promptMarkdown).toBe(
        [
          "Kris reacted :tada: to your message msg_9.",
          "",
          "Your message:",
          "> All checks green.",
          "",
          "This is a reaction, not a message. Reply only if it calls for one. To stay silent, reply exactly THREA_NO_RESPONSE.",
        ].join("\n")
      )
      expect(claimed && __testing.resolveSessionControlCommand(claimed)).toBeNull()
    })
  })

  test("claims queued-message only when idle, with no turn pending and no retry wait", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
    })
    let capabilities: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      capabilities = JSON.parse(String(init?.body)).supportedCapabilities
      return new Response(JSON.stringify({ data: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    const ctx = (idle: boolean) =>
      ({
        sessionManager: { getSessionId: () => "runtime" },
        isIdle: () => idle,
        cwd: "/tmp",
        modelRegistry: { getAvailable: () => [] },
        ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
      }) as never
    const claimedWith = async (idle: boolean) => {
      await __testing.claimNextInvocation(ctx(idle))
      return capabilities
    }

    try {
      const idle = await claimedWith(true)
      const busy = await claimedWith(false)
      __testing.setRateLimitWaitForTesting(true)
      const retryWait = await claimedWith(true)
      __testing.setRateLimitWaitForTesting(false)
      __testing.beginPendingInvocation({ id: "binv_pending", activeStreamId: "stream_1" } as never)
      const turnPending = await claimedWith(true)

      expect({ idle, busy, retryWait, turnPending }).toEqual({
        idle: ["active-scratchpad", "mentionable", "reaction", "queued-message", "session-control"],
        busy: ["active-scratchpad", "mentionable", "reaction"],
        retryWait: ["active-scratchpad", "mentionable", "reaction", "session-control"],
        turnPending: ["active-scratchpad", "mentionable", "reaction"],
      })
    } finally {
      fetchSpy.mockRestore()
      __testing.setRateLimitWaitForTesting(false)
      __testing.clearPendingForTesting()
    }
  })

  test("a /stop that ends a rate-limit wait reruns the claim loop, so a queued message is claimed at once", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
    })
    __testing.beginPendingInvocation({ id: "binv_primary", activeStreamId: "stream_1" } as never)
    __testing.setRateLimitWaitForTesting(true)
    const served = { stop: false, queued: false }
    const deliveries: Array<{ text: string; options?: { deliverAs: string } }> = []
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      if (url.endsWith("/bot-invocations/claim")) {
        const capabilities = JSON.parse(String(init?.body)).supportedCapabilities as string[]
        if (!served.stop) {
          served.stop = true
          return json({
            data: {
              id: "binv_stop",
              activeStreamId: "stream_1",
              sourceMessageId: "msg_stop",
              promptMarkdown: "/stop",
              requiredCapability: "session-control",
              claimToken: "claim_stop",
              claimExpiresAt: null,
            },
          })
        }
        if (!served.queued && capabilities.includes("queued-message")) {
          served.queued = true
          return json({
            data: {
              id: "binv_queued",
              activeStreamId: "stream_1",
              sourceMessageId: "msg_queued",
              promptMarkdown: "later",
              requiredCapability: "queued-message",
              claimToken: "claim_queued",
              claimExpiresAt: null,
            },
          })
        }
        return json({ data: null })
      }
      if (url.includes("/streams/stream_1/messages?")) return json({ data: [] })
      return json({ data: {} })
    }) as typeof fetch)
    const ctx = {
      sessionManager: { getSessionId: () => "runtime", getBranch: () => [] },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
      ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
    } as never
    const pi = {
      sendUserMessage: (text: string, options?: { deliverAs: string }) => deliveries.push({ text, options }),
    } as never

    try {
      await __testing.claimIfIdle(pi, ctx)
      expect({
        served,
        deliveries: deliveries.map(({ text, options }) => ({ endsWithPrompt: text.endsWith("\nlater"), options })),
      }).toEqual({
        served: { stop: true, queued: true },
        deliveries: [{ endsWithPrompt: true, options: undefined }],
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("a queued message that reads like a command is injected as a fresh turn, never run", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
    })
    let served = false
    const deliveries: Array<{ text: string; options?: { deliverAs: string } }> = []
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/bot-invocations/claim")) {
        if (served) return json({ data: null })
        served = true
        return json({
          data: {
            id: "binv_queued_model",
            activeStreamId: "stream_1",
            sourceMessageId: "msg_queued_model",
            promptMarkdown: "/model foo",
            requiredCapability: "queued-message",
            claimToken: "claim_queued_model",
            claimExpiresAt: null,
          },
        })
      }
      if (url.includes("/streams/stream_1/messages?")) return json({ data: [] })
      return json({ data: {} })
    }) as typeof fetch)
    let modelChanges = 0
    const setModel = async () => {
      modelChanges++
      return true
    }
    const ctx = {
      sessionManager: { getSessionId: () => "runtime", getBranch: () => [] },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
      ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
    } as never
    const pi = {
      setModel,
      sendUserMessage: (text: string, options?: { deliverAs: string }) => deliveries.push({ text, options }),
    } as never

    try {
      await __testing.claimIfIdle(pi, ctx)
      expect({
        deliveries: deliveries.map(({ text, options }) => ({ endsWithPrompt: text.endsWith("\n/model foo"), options })),
        modelChanges,
      }).toEqual({
        deliveries: [{ endsWithPrompt: true, options: undefined }],
        modelChanges: 0,
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("a fresh session runs /model and /thinking as its first deliveries before its first turn", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
    })
    const queue = [
      { id: "binv_model", promptMarkdown: "/model provider/model-a", requiredCapability: "session-control" },
      { id: "binv_thinking", promptMarkdown: "/thinking high", requiredCapability: "session-control" },
      { id: "binv_first", promptMarkdown: "hello", requiredCapability: "active-scratchpad" },
    ]
    const json = (data: unknown) =>
      new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } })
    const published: Array<{ currentModel?: string; currentThinkingLevel?: string }> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      if (url.endsWith("/bot-runtime/presence")) {
        const { currentModel, currentThinkingLevel } = JSON.parse(String(init?.body)).capabilities
        published.push({ currentModel, currentThinkingLevel })
      }
      if (url.endsWith("/bot-invocations/claim")) {
        const next = queue.shift()
        return json({
          data: next
            ? {
                ...next,
                activeStreamId: "stream_1",
                sourceMessageId: `msg_${next.id}`,
                claimToken: "claim",
                claimExpiresAt: null,
              }
            : null,
        })
      }
      if (url.includes("/streams/stream_1/messages?")) return json({ data: [] })
      return json({ data: {} })
    }) as typeof fetch)
    const modelA = { provider: "provider", id: "model-a", name: "Model A", input: ["text"] }
    const events: string[] = []
    let thinking = "off"
    __testing.setThinkingLevelReaderForTesting(() => thinking)
    const session: { model?: typeof modelA } = {}
    const ctx = {
      sessionManager: { getSessionId: () => "runtime", getBranch: () => [] },
      isIdle: () => true,
      cwd: "/tmp",
      get model() {
        return session.model
      },
      modelRegistry: { getAvailable: () => [modelA] },
      ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
    } as never
    const pi = {
      setModel: async (model: typeof modelA) => {
        session.model = model
        events.push(`model ${model.provider}/${model.id}`)
        return true
      },
      getThinkingLevel: () => thinking,
      setThinkingLevel: (level: string) => {
        thinking = level
        events.push(`thinking ${level}`)
      },
      sendUserMessage: (text: string) => events.push(`turn ${text.endsWith("hello")}`),
    } as never

    try {
      await __testing.claimIfIdle(pi, ctx)
      expect(events).toEqual(["model provider/model-a", "thinking high", "turn true"])
      expect(published).toContainEqual({ currentModel: "provider/model-a", currentThinkingLevel: "off" })
      expect(published.at(-1)).toEqual({ currentModel: "provider/model-a", currentThinkingLevel: "high" })
      const capabilities = __testing.buildRuntimeCapabilities(
        ctx,
        () => false,
        () => []
      )
      expect(
        (capabilities.modelSuggestions as Array<{ value: string }>).map((suggestion) => suggestion.value)
      ).toContain(capabilities.currentModel)
      expect(capabilities.thinkingLevels).toContain(capabilities.currentThinkingLevel)
    } finally {
      __testing.setThinkingLevelReaderForTesting(undefined)
      fetchSpy.mockRestore()
    }
  })

  test("drains all pending invocations from one wakeup", async () => {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { runtime: { enabled: true, instanceId: "pi-instance", runtimeSessionId: "runtime" } },
    })
    const expectedMessages = Array.from({ length: 12 }, (_, index) => `message-${index + 1}`)
    const queued = [...expectedMessages]
    let claimRequests = 0
    const deliveries: Array<{ text: string; options?: { deliverAs: string } }> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith("/bot-invocations/claim")) {
        const promptMarkdown = queued.shift()
        claimRequests++
        return new Response(
          JSON.stringify({
            data: promptMarkdown
              ? {
                  id: `binv_${promptMarkdown}`,
                  activeStreamId: "stream_1",
                  sourceMessageId: `msg_${promptMarkdown}`,
                  promptMarkdown,
                  claimToken: `claim_${promptMarkdown}`,
                  claimExpiresAt: null,
                }
              : null,
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("/streams/stream_1/messages?")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    const ctx = {
      sessionManager: { getSessionId: () => "runtime" },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
      ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
    } as never
    const pi = {
      sendUserMessage: (text: string, options?: { deliverAs: string }) => deliveries.push({ text, options }),
    } as never

    try {
      const result = await __testing.claimIfIdle(pi, ctx)
      expect({
        result,
        claimRequests,
        firstDeliveryEndsWithPrompt: deliveries[0]?.text.endsWith(`\n${expectedMessages[0]}`),
        deliveryOptions: deliveries.map(({ options }) => options),
        steeredTexts: deliveries.slice(1).map(({ text }) => text),
      }).toEqual({
        result: true,
        claimRequests: 13,
        firstDeliveryEndsWithPrompt: true,
        deliveryOptions: [undefined, ...Array.from({ length: 11 }, () => ({ deliverAs: "steer" }))],
        steeredTexts: expectedMessages.slice(1).map((message) => `Message msg_${message}:\n${message}`),
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("session-scoped lifecycle isolation", () => {
  afterEach(() => {
    delete process.env.TMUX_PANE
    __testing.teardownTransport()
    __testing.setSupervisedRevivalBlockedForTesting(false)
    __testing.clearPendingForTesting()
    __testing.setConfigForTesting(undefined)
  })

  test("closes a claim returned after shutdown before teardown completes", async () => {
    const shutdownHandlers: Array<(event: unknown, ctx: unknown) => Promise<void>> = []
    threaRemote({
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: () => {},
      on: (event: string, handler: (event: unknown, ctx: unknown) => Promise<void>) => {
        if (event === "session_shutdown") shutdownHandlers.push(handler)
      },
    } as never)
    __testing.teardownTransport()
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: { parent: { enabled: true, instanceId: "pi-parent", runtimeSessionId: "parent" } },
    })
    let releaseClaim!: () => void
    const claimGate = new Promise<void>((resolve) => (releaseClaim = resolve))
    const writes: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith("/bot-invocations/claim")) {
        await claimGate
        return new Response(
          JSON.stringify({
            data: {
              id: "binv_late",
              activeStreamId: "stream_1",
              sourceMessageId: "msg_1",
              promptMarkdown: "late work",
              claimToken: "claim_late",
              claimExpiresAt: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.endsWith("/bot-invocations/binv_late/fail")) writes.push("fail")
      if (url.endsWith("/bot-runtime/presence")) writes.push("offline")
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
    const ctx = {
      sessionManager: { getSessionId: () => "parent" },
      isIdle: () => true,
      cwd: "/tmp",
      ui: { setStatus: () => {}, notify: () => {} },
    } as never

    try {
      const claim = __testing.claimIfIdle({} as never, ctx)
      await Bun.sleep(0)
      const shutdown = shutdownHandlers[0]!({ reason: "quit" }, ctx)
      releaseClaim()
      expect(await claim).toBe(false)
      await shutdown
      expect(writes.at(0)).toBe("fail")
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("reload claim continuity", () => {
  test("starts transport and polling even when the session-start heartbeat fails", async () => {
    const handlers = new Map<string, (event: unknown, ctx: any) => Promise<void>>()
    const pi = {
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: () => {},
      on: (event: string, handler: (event: unknown, ctx: any) => Promise<void>) => handlers.set(event, handler),
      sendUserMessage: () => {},
    }
    threaRemote(pi as never)

    const runtimeSessionId = "runtime_heartbeat_failure"
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      pollMs: 10,
      linkedSessions: {
        [runtimeSessionId]: {
          enabled: true,
          instanceId: "pi-heartbeat-failure",
          runtimeSessionId,
          rootStreamId: "stream_1",
          activeStreamId: "stream_1",
        },
      },
    })
    const ctx = {
      sessionManager: { getSessionId: () => runtimeSessionId, getBranch: () => [] },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
      ui: {
        setStatus: () => {},
        notify: () => {},
        theme: { fg: (_tone: string, text: string) => text },
      },
    }
    const requests: string[] = []
    let failPresence = true
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = String(input)
      requests.push(url)
      if (url.endsWith("/bot-runtime/presence") && failPresence) {
        failPresence = false
        return new Response(JSON.stringify({ error: "temporary" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        })
      }
      const data = url.endsWith("/bot-invocations/claim") ? null : {}
      return new Response(JSON.stringify(url.includes("/api/workspaces/") ? {} : { data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)

    try {
      await handlers.get("session_start")!({ reason: "reload" }, ctx)
      await Bun.sleep(30)

      expect(requests.some((url) => url.endsWith("/bot-invocations/claim"))).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("a Threa-triggered /reload leaves the claim loop able to claim the next message", async () => {
    const handlers = new Map<string, (event: unknown, ctx: any) => Promise<void>>()
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>()
    const deliveries: Array<{ text: string; options?: unknown }> = []
    const pi = {
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> }) =>
        commands.set(name, options),
      on: (event: string, handler: (event: unknown, ctx: any) => Promise<void>) => handlers.set(event, handler),
      sendUserMessage: (text: string, options?: unknown) => deliveries.push({ text, options }),
    }
    threaRemote(pi as never)

    const runtimeSessionId = "runtime_threa_reload"
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      pollMs: 10,
      linkedSessions: {
        [runtimeSessionId]: {
          enabled: true,
          instanceId: "pi-threa-reload",
          runtimeSessionId,
          rootStreamId: "stream_1",
          activeStreamId: "stream_1",
        },
      },
    })
    const ctx = {
      sessionManager: { getSessionId: () => runtimeSessionId, getBranch: () => [] },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
      ui: {
        setStatus: () => {},
        notify: () => {},
        theme: { fg: (_tone: string, text: string) => text },
      },
      reload: async () => {
        reloadRuns++
        await handlers.get("session_shutdown")!({ reason: "reload" }, ctx)
        await handlers.get("session_start")!({ reason: "reload" }, ctx)
      },
    }
    let reloadRuns = 0
    let offer = false
    let claimedAfterReload = 0
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/bot-invocations/claim")) {
        if (!offer) {
          return new Response(JSON.stringify({ data: null }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        }
        offer = false
        claimedAfterReload++
        return new Response(
          JSON.stringify({
            data: {
              id: "binv_after_reload",
              activeStreamId: "stream_1",
              sourceMessageId: "msg_after",
              promptMarkdown: "Hiya",
              claimToken: "claim_after",
              claimExpiresAt: null,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      }
      if (url.includes("/streams/stream_1/messages?")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      }
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)

    try {
      await handlers.get("session_start")!({ reason: "startup" }, ctx)
      await __testing.runReloadCommand(
        pi as never,
        {
          id: "binv_reload",
          activeStreamId: "stream_1",
          sourceMessageId: "msg_reload",
          promptMarkdown: "/reload",
          claimToken: "claim_reload",
          claimedInstanceId: "pi-threa-reload",
          claimExpiresAt: null,
        } as never,
        ctx as never
      )
      expect(__testing.reloadPending()).toBe(true)
      await commands.get("threa-remote-reload")!.handler("", ctx)

      offer = true
      for (let i = 0; i < 100 && claimedAfterReload === 0; i++) await Bun.sleep(50)

      expect(reloadRuns).toBe(1)
      expect(claimedAfterReload).toBe(1)
      expect(deliveries.some((delivery) => delivery.text.includes("Hiya"))).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("recovered completion retry", () => {
  test("keeps the restored claim and retries a transient completion failure", async () => {
    const runtimeSessionId = "runtime_recovered_completion"
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: {
        [runtimeSessionId]: {
          enabled: true,
          instanceId: "pi-recovery",
          runtimeSessionId,
          rootStreamId: "stream_1",
          activeStreamId: "stream_1",
        },
      },
    })
    __testing.beginPendingInvocation({
      id: "binv_recovered_completion",
      activeStreamId: "stream_1",
      rootStreamId: "stream_1",
      sourceMessageId: "msg_1",
      promptMarkdown: "finish me",
      claimToken: "claim_recovery",
      claimedInstanceId: "pi-recovery",
      claimExpiresAt: null,
    } as never)
    const ctx = {
      sessionManager: { getSessionId: () => runtimeSessionId },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
    }
    let completionAttempts = 0
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith("/bot-invocations/binv_recovered_completion/complete")) {
        completionAttempts++
        if (completionAttempts === 1) {
          return new Response(JSON.stringify({ error: "temporary" }), {
            status: 503,
            headers: { "content-type": "application/json" },
          })
        }
      }
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)

    try {
      __testing.scheduleRecoveredCompletion("Recovered reply.", ctx as never)
      await Bun.sleep(1200)
      expect(completionAttempts).toBe(2)
      expect(__testing.pendingInvocationId()).toBeUndefined()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("nextQuietPollMs (no-socket idle backoff)", () => {
  test("doubles empty idle ticks to the cap and resets cleanly", () => {
    __testing.resetQuietPollsForTesting()
    expect(__testing.nextQuietPollMs()).toBe(3000)
    expect(__testing.nextQuietPollMs()).toBe(6000)
    expect(__testing.nextQuietPollMs()).toBe(12000)
    for (let i = 0; i < 10; i++) __testing.nextQuietPollMs()
    expect(__testing.nextQuietPollMs()).toBe(__testing.NO_SOCKET_POLL_CAP_MS)
    __testing.resetQuietPollsForTesting()
    expect(__testing.nextQuietPollMs()).toBe(3000)
  })
})

describe("archived-scratchpad wind-down", () => {
  const ctx = {
    sessionManager: { getSessionId: () => "runtime" },
    isIdle: () => true,
    cwd: "/tmp",
    ui: { notify: () => {}, setStatus: () => {}, theme: { fg: (_tone: string, text: string) => text } },
  } as never

  function linkConfig() {
    __testing.setConfigForTesting({
      baseUrl: "https://app.threa.io",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: {
        runtime: {
          enabled: true,
          instanceId: "pi-instance",
          runtimeSessionId: "runtime",
          rootStreamId: "stream_root",
        },
      },
    })
  }

  afterEach(() => {
    __testing.clearArchivePendingForTesting()
    __testing.setConfigForTesting(undefined)
  })

  test("an archive with no push detaches on the poll probe and suspends claiming", async () => {
    linkConfig()
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      async (input) =>
        new Response(
          JSON.stringify(
            String(input).endsWith("/streams/stream_root")
              ? { data: { archivedAt: "2026-07-20T10:00:00.000Z" } }
              : { data: {} }
          ),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    )
    try {
      await __testing.probeArchiveState(ctx)

      expect(__testing.archivePendingRootStreamId()).toBe("stream_root")
      expect(await __testing.claimIfIdle({} as never, ctx)).toBe(false)
      expect(__testing.nextQuietPollMs()).toBe(45_000)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("should ignore an archive push for a retired root when a different root is linked", async () => {
    linkConfig()
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response(JSON.stringify({ data: {} }), { status: 200, headers: { "content-type": "application/json" } })
    )
    try {
      __testing.handleArchivePush(ctx, { runtimeSessionId: "runtime", rootStreamId: "stream_retired" })
      const afterRetired = __testing.archivePendingRootStreamId()
      __testing.handleArchivePush(ctx, { runtimeSessionId: "runtime", rootStreamId: "stream_root" })

      expect({ afterRetired, afterLinked: __testing.archivePendingRootStreamId() }).toEqual({
        afterRetired: undefined,
        afterLinked: "stream_root",
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("an unarchive inside the grace window reattaches instead of winding down", async () => {
    linkConfig()
    let archived = true
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input)
      let body: { data: Record<string, unknown> } = { data: {} }
      if (url.endsWith("/streams/stream_root")) {
        body = { data: { archivedAt: archived ? "2026-07-20T10:00:00.000Z" : null } }
      } else if (url.endsWith("/bot-runtime/sessions")) {
        body = { data: { rootStreamId: "stream_root", runtimeSessionId: "runtime" } }
      }
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    })
    try {
      await __testing.probeArchiveState(ctx)
      expect(__testing.archivePendingRootStreamId()).toBe("stream_root")

      archived = false
      await __testing.probeArchiveState(ctx)

      expect(__testing.archivePendingRootStreamId()).toBeUndefined()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("the grace expiring while still archived hands the worktree to harnessd and takes the window down", async () => {
    linkConfig()
    let windowsKilled = 0
    __testing.setArchiveWindDownForTesting(50, () => {
      windowsKilled += 1
      return true
    })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      async (input) =>
        new Response(
          JSON.stringify(
            String(input).endsWith("/streams/stream_root")
              ? { data: { archivedAt: "2026-07-20T10:00:00.000Z" } }
              : { data: {} }
          ),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    )
    try {
      await __testing.probeArchiveState(ctx)
      expect(__testing.archivePendingRootStreamId()).toBe("stream_root")
      expect(windowsKilled).toBe(0)

      await Bun.sleep(120)

      expect({
        windowsKilled,
        pending: __testing.archivePendingRootStreamId(),
        marked: readHarnessLinks()
          .filter((link) => link.runtimeSessionId === "runtime")
          .map((link) => ({ worktree: link.worktree, requested: typeof link.windDownRequestedAt === "string" })),
      }).toEqual({
        windowsKilled: 1,
        pending: undefined,
        marked: [{ worktree: "/tmp", requested: true }],
      })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("invocation edit regressions", () => {
  const runtimeSessionId = "runtime_matrix"

  const deferred = <T = void>() => {
    let resolve!: (value: T | PromiseLike<T>) => void
    let reject!: (reason?: unknown) => void
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    return { promise, resolve, reject }
  }

  const waitFor = async (predicate: () => boolean, label: string) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (predicate()) return
      await Bun.sleep(1)
    }
    throw new Error(`timed out waiting for ${label}`)
  }

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })

  const context = (options: { idle?: boolean; branch?: unknown[]; abort?: () => void } = {}) =>
    ({
      sessionManager: {
        getSessionId: () => runtimeSessionId,
        getBranch: () => options.branch ?? [],
      },
      isIdle: () => options.idle ?? false,
      abort: options.abort ?? (() => {}),
      cwd: testStorageDirectory,
      modelRegistry: { getAvailable: () => [] },
      ui: {
        setStatus: () => {},
        notify: () => {},
        theme: { fg: (_tone: string, text: string) => text },
      },
    }) as any

  const configure = (linked = false) => {
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_1",
      apiKey: "key",
      ...(linked
        ? {
            linkedSessions: {
              [runtimeSessionId]: {
                enabled: true,
                instanceId: "pi-matrix",
                runtimeSessionId,
                rootStreamId: "stream_1",
                activeStreamId: "stream_1",
              },
            },
          }
        : {}),
    })
  }

  async function observe(
    claim: ReturnType<typeof invocation>,
    pi: Record<string, unknown>,
    ctx: any,
    options: {
      initialState?: "unstarted" | "processing" | "running" | "recovery"
      sync?: (callbacks: any) => Promise<void> | void
      recordSteps?: (...args: any[]) => Promise<void>
      updatePresence?: (...args: any[]) => Promise<void>
    } = {}
  ) {
    let callbacks: any
    let unregisters = 0
    __testing.setTransportForTesting({
      observeClaim: (params: any) => {
        callbacks = params.callbacks
        return {
          sync: async () => options.sync?.(callbacks),
          unregister: () => {
            unregisters++
          },
        }
      },
      recordSteps: options.recordSteps ?? (async () => {}),
      updatePresence: options.updatePresence ?? (async () => {}),
      disconnect: () => {},
    })
    const active = await __testing.observeInvocation(
      pi as never,
      ctx,
      claim as never,
      options.initialState ?? "running"
    )
    return { active, callbacks, unregisters: () => unregisters }
  }

  const plaintextUpdate = (claim: TestInvocation, revision: number, promptMarkdown: string) => ({
    invocationId: claim.id,
    sourceMessageId: claim.sourceMessageId,
    sourceRevision: revision,
    delivery: "plaintext" as const,
    promptMarkdown,
    attachmentRefs: [],
  })

  const sourceMessage = (claim: TestInvocation, content: string, overrides: Record<string, unknown> = {}) => ({
    id: claim.sourceMessageId,
    authorType: "user",
    sequence: "1",
    content,
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  })

  const sourceMessages = (...messages: Array<Record<string, unknown>>) => json({ data: messages })

  test("initial sync applies the latest revision before processing and unregisters on cancellation", async () => {
    configure()
    const claim = invocation("binv_observed")
    const ctx = context()
    __testing.beginPendingInvocation(claim as never)
    const events: string[] = []
    let callbacks: any
    let unregisters = 0
    __testing.setTransportForTesting({
      observeClaim: (params: any) => {
        callbacks = params.callbacks
        return {
          sync: async () => {
            events.push("sync")
            expect(await callbacks.onInputUpdated(plaintextUpdate(claim, 2, "edited"))).toBe("applied")
          },
          unregister: () => {
            unregisters++
          },
        }
      },
      disconnect: () => {},
    })
    const pi = { sendUserMessage: () => events.push("steer") }

    expect(await __testing.observeInvocation(pi as never, ctx, claim as never)).toBe(true)
    expect({ events, observed: __testing.observedInvocationCount() }).toEqual({ events: ["sync"], observed: 1 })
    expect(__testing.pendingInvocationState()).toMatchObject({ sourceRevision: 2, promptMarkdown: "edited" })

    await callbacks.onCancelled({ invocationId: claim.id, sourceRevision: 2, reason: "source_deleted" })
    expect({
      pending: __testing.pendingInvocationId(),
      observed: __testing.observedInvocationCount(),
      unregisters,
    }).toEqual({ pending: undefined, observed: 0, unregisters: 1 })
  })

  test("rate-limit retry composes the edited secondary prompt without replacing the primary", async () => {
    configure(true)
    const primary = invocation("binv_retry_composed_primary", 1, "primary source")
    const secondary = invocation("binv_retry_composed_secondary", 1, "secondary old")
    const ctx = context({ idle: true })
    const callbacks = new Map<string, any>()
    __testing.setTransportForTesting({
      observeClaim: (params: any) => {
        callbacks.set(params.invocationId, params.callbacks)
        return { sync: async () => {}, unregister: () => {} }
      },
      recordSteps: async () => {},
      updatePresence: async () => {},
      disconnect: () => {},
    })
    const pi = { sendUserMessage: (_text: string) => {} }
    __testing.beginPendingInvocation(primary as never)
    __testing.setPendingRuntimeForTesting({
      invocationPrompt: "primary canonical full prompt",
      steered: [{ invocation: secondary as never, retryPrompt: "secondary old steer" }],
      waitingForRetry: true,
      retryAttempts: 1,
    })
    expect(await __testing.observeInvocation(pi as never, ctx, primary as never, "running")).toBe(true)
    expect(await __testing.observeInvocation(pi as never, ctx, secondary as never, "running")).toBe(true)
    const sends: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("/streams/stream_1/messages?"))
        return sourceMessages(
          sourceMessage(primary, "primary source"),
          sourceMessage(secondary, "secondary newest", { sequence: "2", createdAt: "2026-01-01T00:00:01Z" })
        )
      return json({ data: {} })
    })
    try {
      expect(await callbacks.get(secondary.id).onInputUpdated(plaintextUpdate(secondary, 2, "secondary newest"))).toBe(
        "applied"
      )
      expect(__testing.pendingRuntimeState()).toMatchObject({
        invocationPrompt: "primary canonical full prompt",
        steered: [{ retryPrompt: expect.stringContaining("secondary newest") }],
      })
      __testing.savePendingSnapshot(ctx)
      const snapshot = JSON.parse(
        readFileSync(__testing.pendingSnapshotPathForTesting(runtimeSessionId), "utf8")
      ) as any
      expect(snapshot.steered[0].retryPrompt).toContain("secondary newest")
      await __testing.executeProviderRetry(
        { sendUserMessage: (text: string) => sends.push(text) } as never,
        ctx,
        1,
        __testing.sessionLifecycleGeneration()
      )
      expect(sends).toHaveLength(1)
      expect(sends[0]).toContain("primary canonical full prompt")
      expect(sends[0]).toContain("secondary newest")
      expect(sends[0]).not.toContain("secondary old steer")
      expect(sends[0]!.indexOf("primary canonical full prompt")).toBeLessThan(sends[0]!.indexOf("secondary newest"))
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("closes a turn that produced no text as noResponse instead of posting filler", async () => {
    configure(true)
    const turn = invocation("binv_silent_turn", 1, "say nothing")
    const ctx = context({ idle: true })
    __testing.setTransportForTesting({
      observeClaim: () => ({ sync: async () => {}, unregister: () => {} }),
      recordSteps: async () => {},
      updatePresence: async () => {},
      disconnect: () => {},
    })
    __testing.beginPendingInvocation(turn as never)
    expect(await __testing.observeInvocation({} as never, ctx, turn as never, "running")).toBe(true)
    const bodies: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input, init) => {
      if (String(input).endsWith(`/bot-invocations/${turn.id}/complete`)) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      }
      return json({ data: {} })
    }) as typeof fetch)
    try {
      await __testing.completePending("   ", ctx)
      expect({
        closes: bodies.length,
        noResponse: bodies[0]?.noResponse,
        postedMarkdown: bodies[0]?.finalMessageMarkdown !== undefined,
      }).toEqual({ closes: 1, noResponse: true, postedMarkdown: false })
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("old provider settlement cannot complete after a newer turn starts", async () => {
    configure(true)
    const claim = invocation("binv_output_provider")
    const ctx = context()
    const handlers = new Map<string, (event: any, ctx: any) => Promise<void>>()
    const pi = {
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: () => {},
      on: (event: string, handler: (event: any, ctx: any) => Promise<void>) => handlers.set(event, handler),
      sendUserMessage: () => {},
    }
    threaRemote(pi as never)
    __testing.beginPendingInvocation(claim as never)
    __testing.setPendingRuntimeForTesting({ invocationPrompt: "old full prompt" })
    const oldSettlementGate = deferred<void>()
    let traceCalls = 0
    const observation = await observe(claim, pi, ctx, {
      recordSteps: async () => {
        traceCalls++
        if (traceCalls === 1) await oldSettlementGate.promise
      },
    })
    const completions: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes("/streams/stream_1/messages?")) return sourceMessages(sourceMessage(claim, "edited prompt"))
      if (url.endsWith(`/bot-invocations/${claim.id}/complete`)) {
        completions.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      }
      return json({ data: {} })
    })
    try {
      __testing.armPendingOutputForTesting()
      await handlers.get("turn_start")!({ turnIndex: 0 }, ctx)
      await handlers.get("after_provider_response")!({ status: 500, headers: {} }, ctx)
      const oldEnd = handlers.get("agent_end")!({ messages: [] }, ctx)
      await waitFor(() => traceCalls === 1, "old provider settlement trace")
      expect(await observation.callbacks.onInputUpdated(plaintextUpdate(claim, 2, "edited prompt"))).toBe("applied")
      await handlers.get("turn_start")!({ turnIndex: 1 }, ctx)
      oldSettlementGate.resolve()
      await oldEnd
      expect(completions).toEqual([])
      await handlers.get("message_end")!({ message: { role: "assistant", content: "new provider answer" } }, ctx)
      await handlers.get("agent_end")!({ messages: [] }, ctx)
      expect(completions).toEqual([
        expect.objectContaining({ sourceRevision: 2, finalMessageMarkdown: "new provider answer" }),
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("successful sealed ack and E2E no-response fallback both release observation ownership", async () => {
    configure()
    const ctx = context({ idle: true })
    const sealedClaim = invocation("binv_sealed_ack")
    const sealedObservation = await observe(sealedClaim, {}, ctx, { initialState: "processing" })
    const fallbackClaim = { ...invocation("binv_e2e_fallback"), sealedAck: { invalid: true } }
    const fallbackObservation = await observe(fallbackClaim, {}, ctx, { initialState: "processing" })
    const bodies: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith("/complete")) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        bodies.push(body)
        if (body.finalMessageMarkdown) {
          return new Response(JSON.stringify({ error: { code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        }
      }
      return json({ data: {} })
    })
    try {
      expect(
        await __testing.completeInvocationWithMarkdown(sealedClaim as never, "sealed ack", ctx, {
          sealAck: async () => ({ messageId: "sealed_ack", ciphertext: "cipher", envelope: {} }) as never,
        })
      ).toBe(true)
      expect(await __testing.completeInvocationWithMarkdown(fallbackClaim as never, "fallback ack", ctx)).toBe(false)
      expect({
        sealed: sealedObservation.unregisters(),
        fallback: fallbackObservation.unregisters(),
        noResponseFallback: bodies.some((body) => body.noResponse === true),
      }).toEqual({ sealed: 1, fallback: 1, noResponseFallback: true })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("Pi threa_react tool", () => {
  const registerTool = () => {
    const tools = new Map<string, { execute: (id: string, params: unknown) => Promise<unknown> }>()
    threaRemote({
      registerCommand: () => {},
      on: () => {},
      registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never),
      getThinkingLevel: () => "off",
    } as never)
    return tools.get("threa_react")!
  }
  const configure = () =>
    __testing.setConfigForTesting({ baseUrl: "https://example.test", workspaceId: "ws_123", apiKey: "threa_bk_test" })
  const spyFetch = () => {
    const calls: Array<{ url: string; method?: string }> = []
    const spy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      calls.push({ url: String(input), method: init?.method })
      return new Response(null, { status: 204 })
    }) as typeof fetch)
    return { calls, spy }
  }

  test("reacts to the named message with PUT", async () => {
    const tool = registerTool()
    configure()
    const { calls, spy } = spyFetch()
    try {
      await tool.execute("call_1", { emoji: "👍", messageId: "msg_binv_react" })
      expect(calls).toEqual([
        {
          url: `https://example.test/api/v1/workspaces/ws_123/messages/msg_binv_react/reactions/${encodeURIComponent("👍")}`,
          method: "PUT",
        },
      ])
    } finally {
      spy.mockRestore()
    }
  })
})

describe("E2E key location", () => {
  test("should keep keys in the host-wide ~/.threa/e2e-keys when running outside the test runner", () => {
    expect(__testing.e2eKeyDirFor("/usr/local/bin/pi")).toBe(join(homedir(), ".threa", "e2e-keys"))
  })
})

describe("buildPersistedConfig linked sessions", () => {
  test("should keep another instance's linkedSessions entry when disk and memory both carry links", () => {
    const link = (rootStreamId: string) => ({ enabled: true, instanceId: `pi-${rootStreamId}`, rootStreamId })
    const result = __testing.buildPersistedConfig(
      {
        baseUrl: "https://example.test",
        workspaceId: "ws_123",
        apiKey: "threa_bk_test",
        linkedSessions: { mine: link("stream_mine") },
      } as never,
      { linkedSessions: { theirs: link("stream_theirs") } } as never
    )
    expect(result.linkedSessions).toEqual({ theirs: link("stream_theirs"), mine: link("stream_mine") })
  })
})

describe("request timeout", () => {
  test("should reject request() when the body stalls past the fetch timeout", async () => {
    __testing.setConfigForTesting({ baseUrl: "https://example.test", workspaceId: "ws_123", apiKey: "threa_bk_test" })
    __testing.setRequestTimeoutMsForTesting(25)
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      _input: string | URL | Request,
      init?: RequestInit
    ) => {
      const signal = init?.signal as AbortSignal | undefined
      const stalled = new ReadableStream({
        start(controller) {
          signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")))
        },
      })
      return new Response(stalled, { status: 200, headers: { "content-type": "application/json" } })
    }) as typeof fetch)
    try {
      const outcome = await Promise.race([
        __testing.request("/api/v1/stalled").then(
          () => "resolved",
          () => "rejected"
        ),
        Bun.sleep(1_000).then(() => "still stalled"),
      ])
      expect(outcome).toBe("rejected")
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("presence carries the E2E keyring", () => {
  test("should include e2eKeys in the first presence heartbeat when the keyring was never ensured", async () => {
    const handlers = new Map<string, (event: unknown, ctx: any) => Promise<void>>()
    threaRemote({
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: () => {},
      on: (event: string, handler: (event: unknown, ctx: any) => Promise<void>) => handlers.set(event, handler),
      sendUserMessage: () => {},
    } as never)
    const runtimeSessionId = "runtime_first_presence"
    __testing.setConfigForTesting({
      baseUrl: "https://example.test",
      workspaceId: "ws_123",
      apiKey: "threa_bk_test",
      linkedSessions: {
        [runtimeSessionId]: {
          enabled: true,
          instanceId: "pi-first-presence",
          runtimeSessionId,
          rootStreamId: "stream_1",
        },
      },
    })
    const presences: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      if (url.endsWith("/bot-runtime/presence")) presences.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify(url.includes("/api/workspaces/") ? {} : { data: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)
    try {
      await handlers.get("session_start")!(
        { reason: "startup" },
        {
          sessionManager: { getSessionId: () => runtimeSessionId, getBranch: () => [] },
          isIdle: () => true,
          cwd: "/tmp",
          modelRegistry: { getAvailable: () => [] },
          ui: { setStatus: () => {}, notify: () => {}, theme: { fg: (_tone: string, text: string) => text } },
        }
      )
      expect(presences[0]?.e2eKeys).toEqual([{ keyId: expect.any(String), publicKey: expect.any(String) }])
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("a stalled socket dial never blocks the poll loop", () => {
  const runtimeSessionId = "runtime_stalled_dial"
  const linkedConfig = {
    baseUrl: "https://example.test",
    workspaceId: "ws_123",
    apiKey: "threa_bk_test",
    pollMs: 10,
    linkedSessions: {
      [runtimeSessionId]: {
        enabled: true,
        instanceId: "pi-stalled-dial",
        runtimeSessionId,
        rootStreamId: "stream_1",
        activeStreamId: "stream_1",
        streamUrlPath: "/s/stream_1",
      },
    },
  }

  function register() {
    const handlers = new Map<string, (event: unknown, ctx: any) => Promise<void>>()
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>()
    threaRemote({
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> }) =>
        commands.set(name, options),
      on: (event: string, handler: (event: unknown, ctx: any) => Promise<void>) => handlers.set(event, handler),
      sendUserMessage: () => {},
    } as never)
    return { handlers, commands }
  }

  const ctx = {
    sessionManager: { getSessionId: () => runtimeSessionId, getBranch: () => [] },
    isIdle: () => true,
    cwd: "/tmp",
    modelRegistry: { getAvailable: () => [] },
    ui: { setStatus: () => {}, notify: () => {}, theme: { fg: (_tone: string, text: string) => text } },
  }

  function stallTheDial() {
    const claims: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input)
      if (url.endsWith(`/api/workspaces/${linkedConfig.workspaceId}/config`)) {
        return new Promise<Response>((_resolve, reject) =>
          (init?.signal as AbortSignal | undefined)?.addEventListener("abort", () => reject(new Error("aborted")))
        )
      }
      if (url.endsWith("/bot-invocations/claim")) claims.push(url)
      return new Response(JSON.stringify({ data: url.endsWith("/bot-invocations/claim") ? null : {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)
    return { claims, fetchSpy }
  }

  async function waitForClaim(claims: string[]) {
    const deadline = Date.now() + 2_000
    while (claims.length === 0 && Date.now() < deadline) await Bun.sleep(5)
    return claims.length > 0
  }

  test("should claim when transport connect() never resolves on session_start", async () => {
    const { handlers } = register()
    __testing.setConfigForTesting(structuredClone(linkedConfig))
    const { claims, fetchSpy } = stallTheDial()
    try {
      void handlers.get("session_start")!({ reason: "startup" }, ctx)
      expect(await waitForClaim(claims)).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test("should claim when transport connect() never resolves on /remote-control on", async () => {
    const { commands } = register()
    writeFileSync(__testing.storagePaths().configPath, JSON.stringify(linkedConfig))
    const { claims, fetchSpy } = stallTheDial()
    try {
      void commands.get("remote-control")!.handler("on", ctx)
      expect(await waitForClaim(claims)).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("bare /remote-control on a linked session", () => {
  test("should report status and not POST /sessions when bare /remote-control runs on a linked session", async () => {
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>()
    threaRemote({
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> }) =>
        commands.set(name, options),
      on: () => {},
      sendUserMessage: () => {},
    } as never)
    const runtimeSessionId = "runtime_bare_linked"
    writeFileSync(
      __testing.storagePaths().configPath,
      JSON.stringify({
        baseUrl: "https://example.test",
        workspaceId: "ws_123",
        apiKey: "threa_bk_test",
        linkedSessions: {
          [runtimeSessionId]: {
            enabled: true,
            instanceId: "pi-bare-linked",
            runtimeSessionId,
            rootStreamId: "stream_1",
            activeStreamId: "stream_1",
            streamUrlPath: "/s/stream_1",
          },
        },
      })
    )
    const requests: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (input: string | URL | Request) => {
      requests.push(String(input))
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)
    const notices: Array<{ text: string; tone: string }> = []
    try {
      await commands.get("remote-control")!.handler("", {
        sessionManager: { getSessionId: () => runtimeSessionId },
        isIdle: () => true,
        cwd: "/tmp",
        ui: { setStatus: () => {}, notify: (text: string, tone: string) => void notices.push({ text, tone }) },
      })
      expect({
        sessionCreates: requests.filter((url) => url.endsWith("/bot-runtime/sessions")),
        tone: notices.at(-1)?.tone,
        alreadyLinked: notices.at(-1)?.text.startsWith("Threa remote already linked"),
      }).toEqual({ sessionCreates: [], tone: "info", alreadyLinked: true })
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe("first link of a session harnessd started for Threa", () => {
  async function firstLinkBody(runtimeSessionId: string, env: Record<string, string>) {
    const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>()
    threaRemote({
      registerTool: () => {},
      getThinkingLevel: () => "off",
      registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> }) =>
        commands.set(name, options),
      on: () => {},
      sendUserMessage: () => {},
    } as never)
    writeFileSync(
      __testing.storagePaths().configPath,
      JSON.stringify({ baseUrl: "https://example.test", workspaceId: "ws_123", apiKey: "threa_bk_test" })
    )
    const names = ["THREA_INSTANCE_ID", "THREA_RUNTIME_SESSION_ID", "THREA_COLD_START_IF_MISSING"]
    const saved = names.map((name) => process.env[name])
    for (const name of names) delete process.env[name]
    Object.assign(process.env, env)
    const bodies: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      if (String(input).endsWith("/bot-runtime/sessions")) bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ error: "No runtime session link exists for this identity" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch)
    try {
      const outcome = await commands
        .get("remote-control")!
        .handler("", {
          sessionManager: { getSessionId: () => runtimeSessionId },
          isIdle: () => true,
          cwd: "/tmp",
          ui: { setStatus: () => {}, notify: () => {} },
        })
        .then(
          () => "linked",
          () => "failed"
        )
      const linked = JSON.parse(readFileSync(__testing.storagePaths().configPath, "utf8")).linkedSessions
      return { body: bodies[0], outcome, linked }
    } finally {
      fetchSpy.mockRestore()
      names.forEach((name, index) => {
        const value = saved[index]
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      })
    }
  }

  test("should refuse to create a scratchpad when the link Threa started has ended", async () => {
    const runtimeSessionId = "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WB"
    const result = await firstLinkBody(runtimeSessionId, {
      THREA_INSTANCE_ID: "brsi_01KYQ8V2M3N4P5Q6R7S8T9V0WA",
      THREA_RUNTIME_SESSION_ID: runtimeSessionId,
      THREA_COLD_START_IF_MISSING: "error",
    })

    expect({
      instanceId: result.body?.instanceId,
      runtimeSessionId: result.body?.runtimeSessionId,
      ifMissing: result.body?.ifMissing,
      outcome: result.outcome,
      linked: result.linked,
    }).toEqual({
      instanceId: "brsi_01KYQ8V2M3N4P5Q6R7S8T9V0WA",
      runtimeSessionId,
      ifMissing: "error",
      outcome: "failed",
      linked: undefined,
    })
  })

  test("should keep creating a scratchpad for any other session, even one that inherited the variable", async () => {
    const result = await firstLinkBody("runtime_child", {
      THREA_INSTANCE_ID: "brsi_01KYQ8V2M3N4P5Q6R7S8T9V0WA",
      THREA_RUNTIME_SESSION_ID: "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WB",
      THREA_COLD_START_IF_MISSING: "error",
    })

    expect(result.body && "ifMissing" in result.body).toBe(false)
  })
})

describe("session-control settle heartbeat", () => {
  test("should heartbeat available when a no-turn control command fails without throwing", async () => {
    __testing.setConfigForTesting({ baseUrl: "https://example.test", workspaceId: "ws_123", apiKey: "threa_bk_test" })
    const presences: Array<Record<string, unknown>> = []
    __testing.setTransportForTesting({
      observeClaim: () => ({ sync: async () => {}, unregister: () => {} }),
      recordSteps: async () => {},
      updatePresence: async (body: Record<string, unknown>) => void presences.push(body),
      disconnect: () => {},
    })
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(JSON.stringify({ data: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as typeof fetch
    )
    const ctx = {
      sessionManager: { getSessionId: () => "runtime_settle" },
      isIdle: () => true,
      cwd: "/tmp",
      modelRegistry: { getAvailable: () => [] },
      ui: { setStatus: () => {}, notify: () => {} },
    } as never
    const control = invocation("binv_key", 1, "/key", { requiredCapability: "session-control" })
    try {
      expect(await __testing.observeInvocation({} as never, ctx, control as never, "running")).toBe(true)
      await __testing.handleSessionControlInvocation({} as never, ctx, control as never)
      expect(presences.map((body) => ({ status: body.status, accepting: body.acceptingInvocations }))).toEqual([
        { status: "busy", accepting: false },
        { status: "available", accepting: true },
      ])
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
