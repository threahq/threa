import { describe, expect, it, spyOn } from "bun:test"
import { existsSync, readFileSync, unlinkSync } from "node:fs"
import { readCommandClaim, type HarnessSpawnSpec, type SpawnRuntimeOption } from "@threahq/harness-client"
import { CarryOnController } from "./carry-on"
import { createClaudeSessionControl, runClaudeCommand } from "./channel-server"
import * as tmuxControl from "./tmux-control"

const SPAWN_RUNTIMES: SpawnRuntimeOption[] = [
  {
    value: "claude",
    label: "Claude Code",
    thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
    models: [{ value: "opus", label: "Opus" }],
    installed: true,
  },
  {
    value: "pi",
    label: "Pi",
    thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
    models: [{ value: "opencode-go/kimi-k3", label: "Kimi K3" }],
    installed: true,
  },
]

function withTmuxEnv<T>(env: { TMUX?: string; TMUX_PANE?: string }, fn: () => T): T {
  const saved = {
    TMUX: process.env.TMUX,
    TMUX_PANE: process.env.TMUX_PANE,
    THREA_TMUX_TARGET: process.env.THREA_TMUX_TARGET,
    THREA_HARNESSD_ENTRYPOINT: process.env.THREA_HARNESSD_ENTRYPOINT,
  }
  delete process.env.THREA_TMUX_TARGET
  if (env.TMUX === undefined) delete process.env.TMUX
  else process.env.TMUX = env.TMUX
  if (env.TMUX_PANE === undefined) delete process.env.TMUX_PANE
  else process.env.TMUX_PANE = env.TMUX_PANE
  try {
    return fn()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

const CONTEXT = { rootStreamId: "stream_root", streamId: "stream_root", sourceMessageId: "msg_1" }

function steeringControl(carryOn?: () => CarryOnController, refused: () => boolean = () => false) {
  return withTmuxEnv({ TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%1" }, () =>
    createClaudeSessionControl(
      carryOn,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      refused
    )
  )!
}

describe("createClaudeSessionControl", () => {
  it("returns no actuator outside tmux (fail-safe: no control → no commands offered)", () => {
    withTmuxEnv({}, () => {
      expect(createClaudeSessionControl()).toBeUndefined()
    })
  })

  it("does not steer into the pane while the server refuses steers", async () => {
    const pasted = spyOn(tmuxControl, "steerText").mockResolvedValue(true)
    try {
      let refused = true
      const actuator = steeringControl(undefined, () => refused)
      const whileRefused = await actuator.steer!("go left", "stream_1", [])
      refused = false
      const afterRefusal = await actuator.steer!("go right", "stream_1", [])

      expect({ whileRefused, afterRefusal, pastes: pasted.mock.calls.map(([text]) => text) }).toEqual({
        whileRefused: false,
        afterRefusal: true,
        pastes: ["[Steer from the Threa scratchpad — fold into the current work]\ngo right"],
      })
    } finally {
      pasted.mockRestore()
    }
  })

  it("does not steer into a session held on quota; the message waits", async () => {
    const pasted = spyOn(tmuxControl, "steerText").mockResolvedValue(true)
    const inflight = new Set(["binv_1"])
    const carryOn = new CarryOnController(
      {
        isInflight: (invocationId) => inflight.has(invocationId),
        keepAlive: () => undefined,
        reportHold: async () => undefined,
        closeTurn: async () => undefined,
        inject: async () => true,
        holdEnded: () => undefined,
        log: () => undefined,
      },
      { transientResumeDelayMs: 60_000, minResumeDelayMs: 1, resumeJitterMs: 0 }
    )
    try {
      const actuator = steeringControl(() => carryOn)
      carryOn.onTurnStarted("binv_1", "stream_1")
      carryOn.onApiError("binv_1", "API Error: Overloaded")
      const whileHeld = await actuator.steer!("edited text", "stream_1", [])
      carryOn.onInterrupt()
      const afterRelease = await actuator.steer!("edited text", "stream_1", [])

      expect({ whileHeld, afterRelease, pastes: pasted.mock.calls.length }).toEqual({
        whileHeld: false,
        afterRelease: true,
        pastes: 1,
      })
    } finally {
      carryOn.stop()
      pasted.mockRestore()
    }
  })

  it("reports the model and thinking level last set through Threa, in the offered vocabulary, and nothing before", async () => {
    const modelChange = spyOn(tmuxControl, "submitModelChange").mockResolvedValue({ ok: true, confirmed: false })
    const line = spyOn(tmuxControl, "submitLine").mockResolvedValue(true)
    try {
      const actuator = steeringControl()
      const before = { model: actuator.currentModel, level: actuator.currentThinkingLevel }
      await actuator.runCommand("model", " OPUS ", CONTEXT)
      await actuator.runCommand("thinking", "HIGH", CONTEXT)
      await actuator.runCommand("thinking", "bogus", CONTEXT)
      const after = { model: actuator.currentModel, level: actuator.currentThinkingLevel }

      expect({ before, after }).toEqual({
        before: { model: undefined, level: undefined },
        after: { model: "opus", level: "high" },
      })
      expect(actuator.modelSuggestions?.map((suggestion) => suggestion.value)).toContain(after.model)
      expect(actuator.thinkingLevels).toContain(after.level)
    } finally {
      modelChange.mockRestore()
      line.mockRestore()
    }
  })

  it("advertises reconnect only with exact runtime, root, and harness entrypoint", () => {
    withTmuxEnv({ TMUX: "/tmp/tmux-1/default,1,0", TMUX_PANE: "%1" }, () => {
      expect(createClaudeSessionControl(undefined, "runtime", undefined, () => "root")!.commands).toContain("reconnect")
      expect(createClaudeSessionControl(undefined, "runtime", undefined, () => undefined)!.commands).not.toContain(
        "reconnect"
      )
      process.env.THREA_HARNESSD_ENTRYPOINT = "/definitely/missing/harnessd.ts"
      expect(createClaudeSessionControl(undefined, "runtime", undefined, () => "root")!.commands).not.toContain(
        "reconnect"
      )
    })
  })
})

describe("runClaudeCommand validation (paths that never touch tmux)", () => {
  it("accepts only empty or exact --force reconnect args", async () => {
    for (const args of ["--FORCE", "force", "--force=true", "--force --force", "extra"]) {
      expect(await runClaudeCommand("reconnect", args, "runtime", undefined, () => "root")).toEqual({
        ok: false,
        message: "Usage: `/reconnect [--force]`.",
      })
    }
    for (const args of ["", "--force"]) {
      const outcome = await runClaudeCommand("reconnect", args, "runtime", undefined, () => "root")
      expect(outcome.ok).toBe(true)
      expect(outcome.summary).toBe("Reconnect accepted; resuming the linked Claude session.")
      expect(typeof outcome.afterAck).toBe("function")
    }
  })

  it("refuses non-force reconnect during in-flight or quota-held work", async () => {
    const busy = await runClaudeCommand(
      "reconnect",
      "",
      "runtime",
      undefined,
      () => "root",
      () => true
    )
    expect(busy).toEqual({ ok: false, message: "Claude is busy; retry when idle or use `/reconnect --force`." })
    expect(
      (
        await runClaudeCommand(
          "reconnect",
          "--force",
          "runtime",
          undefined,
          () => "root",
          () => true
        )
      ).ok
    ).toBe(true)
  })

  for (const lifecycle of ["shutdown", "archive→same-root restore"] as const) {
    it(`does not launch reconnect when ${lifecycle} wins during deferred delegation quiesce`, async () => {
      let releaseQuiesce!: () => void
      const quiesce = new Promise<void>((resolve) => (releaseQuiesce = resolve))
      let target: {
        stopped: boolean
        linkGeneration: number
        linkState: "unlinked" | "linked" | "detached"
        rootStreamId: string | undefined
      } = { stopped: false, linkGeneration: 1, linkState: "linked", rootStreamId: "root" }
      const outcome = await runClaudeCommand(
        "reconnect",
        "--force",
        "runtime",
        undefined,
        () => "root",
        undefined,
        () => quiesce,
        undefined,
        () => target
      )

      const postAck = outcome.afterAck?.()
      target =
        lifecycle === "shutdown"
          ? { stopped: true, linkGeneration: 1, linkState: "unlinked", rootStreamId: undefined }
          : { stopped: false, linkGeneration: 3, linkState: "linked", rootStreamId: "root" }
      releaseQuiesce()

      await expect(postAck).rejects.toThrow(
        "Remote session changed while delegation intake was quiescing; reconnect was not started."
      )
    })
  }

  const spawnEffects: { specs: HarnessSpawnSpec[]; started: number } = { specs: [], started: 0 }

  const SPAWN_CLAIM = { workspaceId: "ws_1", invocationId: "binv_spawn", instanceId: "cc-1", claimToken: "tok" }

  const runSpawn = async (args: string, activeStreamId = "root", runtimes = SPAWN_RUNTIMES) => {
    const specs: HarnessSpawnSpec[] = (spawnEffects.specs = [])
    spawnEffects.started = 0
    const outcome = await runClaudeCommand(
      "spawn",
      args,
      "runtime",
      undefined,
      () => "root",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { rootStreamId: "root", streamId: "root", sourceMessageId: "msg_slash_spawn" },
      () => activeStreamId,
      (spec: HarnessSpawnSpec) => {
        specs.push(spec)
        return () => {
          spawnEffects.started += 1
        }
      },
      () => runtimes
    )
    const shape = {
      ok: outcome.ok,
      message: outcome.message,
      handoff: typeof outcome.handoff,
      keepsRunning: outcome.handoffKeepsSessionRunning,
    }
    await outcome.handoff?.(SPAWN_CLAIM)
    const claimFile = specs[0]?.claimFile
    const claim = claimFile ? readCommandClaim(claimFile) : undefined
    const brief = specs[0]?.briefFile
    const briefContent = brief ? readFileSync(brief, "utf8") : undefined
    if (brief) unlinkSync(brief)
    return { outcome: shape, specs, started: spawnEffects.started, briefContent, claim }
  }

  it("anchors the thread on the /spawn message, writes the brief, hands harnessd its claim, and posts nothing", async () => {
    const { outcome, specs, started, briefContent, claim } = await runSpawn("pi sidebar fix\nCollapse the sidebar.")

    expect({
      outcome,
      spec: { ...specs[0]!, briefFile: typeof specs[0]!.briefFile, claimFile: typeof specs[0]!.claimFile },
      started,
      briefContent,
      claim,
    }).toEqual({
      outcome: { ok: true, message: undefined, handoff: "function", keepsRunning: true },
      spec: {
        runtime: "pi",
        name: "sidebar fix",
        rootStreamId: "root",
        anchorId: "msg_slash_spawn",
        briefFile: "string",
        claimFile: "string",
      },
      started: 1,
      briefContent: "Collapse the sidebar.",
      claim: { runtime: "claude", ...SPAWN_CLAIM },
    })
  })

  it("should refuse /spawn when the invocation comes from a thread session", async () => {
    await expect(runSpawn("pi sidebar fix\nCollapse the sidebar.", "thread")).rejects.toThrow(
      "Spawn is only available at the scratchpad itself, not inside a thread session."
    )
    expect(spawnEffects).toEqual({ specs: [], started: 0 })
  })

  it("removes the brief and the claim when the harnessd launch fails", async () => {
    let briefFile: string | undefined
    let claimFile: string | undefined
    const outcome = await runClaudeCommand(
      "spawn",
      "pi broken\nfix the thing",
      "runtime",
      undefined,
      () => "root",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { rootStreamId: "root", streamId: "root", sourceMessageId: "msg_slash_spawn" },
      () => "root",
      (spec: HarnessSpawnSpec) => {
        briefFile = spec.briefFile
        claimFile = spec.claimFile
        return () => {
          throw new Error("harnessd missing")
        }
      },
      () => SPAWN_RUNTIMES
    )
    await expect(outcome.handoff?.(SPAWN_CLAIM)).rejects.toThrow("harnessd missing")
    expect({
      wrote: { brief: typeof briefFile, claim: typeof claimFile },
      left: { brief: existsSync(briefFile ?? ""), claim: existsSync(claimFile ?? "") },
    }).toEqual({
      wrote: { brief: "string", claim: "string" },
      left: { brief: false, claim: false },
    })
  })

  const CLAIM = { workspaceId: "ws_1", invocationId: "binv_done", instanceId: "cc-1", claimToken: "tok" }

  const runDone = (
    args: string,
    activeStreamId: string,
    reconnectBusy?: () => boolean,
    invocationRootStreamId = "root",
    launches: unknown[] = []
  ) =>
    runClaudeCommand(
      "done",
      args,
      "runtime",
      undefined,
      () => "root",
      reconnectBusy,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { rootStreamId: invocationRootStreamId, streamId: invocationRootStreamId, sourceMessageId: "msg_slash" },
      () => activeStreamId,
      undefined,
      undefined,
      (runtimeSessionId, rootStreamId, options) => () => {
        launches.push({ runtimeSessionId, rootStreamId, claim: readCommandClaim(options?.claimFile ?? "") })
      }
    )

  it("hands /done off through harnessd with the command's claim, only from a thread session", async () => {
    for (const args of ["", "--force"]) {
      const launches: unknown[] = []
      const outcome = await runDone(args, "thread", undefined, "root", launches)
      expect({ ok: outcome.ok, message: outcome.message, handoff: typeof outcome.handoff }).toEqual({
        ok: true,
        message: undefined,
        handoff: "function",
      })
      await outcome.handoff?.(CLAIM)
      expect(launches).toEqual([
        { runtimeSessionId: "runtime", rootStreamId: "root", claim: { runtime: "claude", ...CLAIM } },
      ])
    }
    for (const args of ["--FORCE", "force", "--force=true", "--force --force", "extra"]) {
      expect(await runDone(args, "thread")).toEqual({ ok: false, message: "Usage: `/done [--force]`." })
    }
    await expect(runDone("", "root")).rejects.toThrow("Done is only available inside a thread session.")
  })

  it("sends one exact allowed key using Claude's parent PID", async () => {
    const sends: unknown[][] = []
    const outcome = await runClaudeCommand(
      "key",
      "ctrl-d",
      "runtime",
      undefined,
      () => "root",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      ((...args: unknown[]) => sends.push(args)) as any,
      { rootStreamId: "root", streamId: "root", sourceMessageId: "msg_slash_spawn" }
    )
    expect({ outcome, sends }).toEqual({
      outcome: { ok: true, summary: "Sent `ctrl-d` to the linked Claude session." },
      sends: [["ctrl-d", process.ppid]],
    })
  })

  it("rejects a key claimed for root A after relinking to root B without sending", async () => {
    const sends: unknown[][] = []
    await expect(
      runClaudeCommand(
        "key",
        "enter",
        "runtime",
        undefined,
        () => "root-b",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        ((...args: unknown[]) => sends.push(args)) as any,
        { rootStreamId: "root-a", streamId: "root-a", sourceMessageId: "msg_slash" }
      )
    ).rejects.toThrow("Key control request no longer matches the linked scratchpad")
    expect(sends).toEqual([])
  })
})
