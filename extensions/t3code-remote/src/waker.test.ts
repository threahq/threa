import { describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { SESSION_START_TIMEOUT_MS, type SessionStarterOptions, type StartableSession } from "@threahq/harness-client"
import { readSessionRecord, sessionDir, t3Install, writeSessionRecord } from "./config"
import { Hibernation } from "./hibernation"
import type { ProviderInfo } from "./t3-client"
import { createT3Waker, createWaker } from "./waker"

describe("createWaker", () => {
  function setup(archived: Record<string, boolean | Error>) {
    const dir = mkdtempSync(join(tmpdir(), "t3wake-"))
    const hibernation = new Hibernation(
      dir,
      () => {},
      () => {}
    )
    hibernation.hibernate({ unit: "threa-t3-a.service", runtimeSessionId: "t3s_a", rootStreamId: "stream_a" })
    hibernation.hibernate({ unit: "threa-t3-b.service", runtimeSessionId: "t3s_b", rootStreamId: "stream_b" })
    hibernation.hibernate({ unit: "threa-t3-c.service", runtimeSessionId: "t3s_c" })
    hibernation.hibernate({ unit: "threa-t3-d.service", runtimeSessionId: "t3s_d", rootStreamId: "stream_d" })
    writeFileSync(join(dir, "notes.txt"), "not a record")
    writeFileSync(join(dir, "threa-t3-e.service.json"), '{"unit": "threa-t3-e.serv')
    const started: string[] = []
    const waker = createWaker({
      hibernating: () => hibernation.list(),
      isArchived: async (rootStreamId) => {
        const verdict = archived[rootStreamId]
        if (verdict instanceof Error) throw verdict
        return verdict ?? true
      },
      start: (unit) => void started.push(unit),
      isRecorded: () => false,
      listStartable: async () => {},
      log: () => {},
    })
    return { waker, started, dir }
  }

  test("a push starts only the unit of the session it names", async () => {
    const { waker, started } = setup({})

    await waker.nudge("t3s_c")
    await waker.nudge("t3s_live")

    expect(started).toEqual(["threa-t3-c.service"])
  })

  test("a reconnect starts restored units, leaves archived and rootless ones, and survives a failed check", async () => {
    const { waker, started, dir } = setup({ stream_a: false, stream_b: true, stream_d: new Error("offline") })

    await waker.sweep()

    expect({ started, kept: existsSync(join(dir, "threa-t3-a.service.json")) }).toEqual({
      started: ["threa-t3-a.service"],
      kept: true,
    })
  })
})

describe("createT3Waker starting sessions", () => {
  const SESSION: StartableSession = {
    rootStreamId: "stream_pad",
    instanceId: "brti_minted",
    runtimeSessionId: "brts_minted",
    runtimeKind: "t3code",
    displayName: "Scratch",
  }
  const UNIT = "threa-t3code-session@brts_minted.service"
  const T0 = Date.parse("2026-12-12T10:00:00.000Z")

  function setup(
    options: {
      refuseStart?: boolean
      providers?: () => Promise<ProviderInfo[]>
      sessionKeys?: SessionStarterOptions["sessionKeys"]
      templateInstalled?: boolean
    } = {}
  ) {
    const install = t3Install(mkdtempSync(join(tmpdir(), "t3wake-start-")))
    if (options.templateInstalled ?? true) {
      mkdirSync(dirname(install.sessionUnitPath), { recursive: true })
      writeFileSync(install.sessionUnitPath, "[Unit]\n")
    }
    const logs: string[] = []
    let now = T0
    let startable: StartableSession[] = []
    const presence: Array<Record<string, unknown>> = []
    const listings: string[] = []
    const reports: Array<Record<string, unknown>> = []
    const systemctl: string[][] = []
    const ticks: Array<() => void> = []
    const build = () =>
      createT3Waker({
        install,
        connectorInstanceId: "t3-host",
        client: {
          updatePresence: async (body) => void presence.push(body),
          listStartableSessions: async (starterInstanceId) => {
            listings.push(starterInstanceId)
            return startable
          },
          reportSessionStartFailed: async (body) => void reports.push(body),
          getStreamArchivedAt: async () => null,
        },
        providers: options.providers ?? (async () => []),
        hibernationDir: join(install.configDir, "hibernating"),
        systemctl: (args) => {
          systemctl.push(args)
          if (options.refuseStart && args[0] === "start") throw new Error(`Unit ${args[1]} not found.`)
        },
        log: (message) => void logs.push(message),
        ...(options.sessionKeys ? { sessionKeys: options.sessionKeys } : {}),
        clock: {
          now: () => now,
          every: (_ms, run) => {
            ticks.push(run)
            return () => {}
          },
        },
      })
    return {
      install,
      build,
      logs,
      presence,
      listings,
      reports,
      systemctl,
      ticks,
      advance: (ms: number) => {
        now += ms
      },
      setStartable: (sessions: StartableSession[]) => {
        startable = sessions
      },
    }
  }

  test("should post starter presence under an instance id distinct from the connector's on start and on each tick", async () => {
    const { build, presence, ticks } = setup()
    const { starter } = build()

    await starter.start()
    ticks[0]!()
    await starter.check()

    const available = {
      runtimeKind: "t3code",
      instanceId: "t3-host-starter",
      status: "available",
      acceptingInvocations: false,
      capabilities: { supervisorHeld: true, sessionStarter: true },
    }
    expect(presence).toEqual([available, available])
  })

  test("should advertise no starter until the session template unit is installed, logging the reinstall once", async () => {
    const { build, install, presence, logs, ticks } = setup({ templateInstalled: false })
    const { starter } = build()

    await starter.start()
    ticks[0]!()
    await starter.check()
    const beforeInstall = presence.length
    mkdirSync(dirname(install.sessionUnitPath), { recursive: true })
    writeFileSync(install.sessionUnitPath, "[Unit]\n")
    ticks[0]!()
    await starter.check()

    expect({ beforeInstall, after: presence.map((body) => body.instanceId), logs }).toEqual({
      beforeInstall: 0,
      after: ["t3-host-starter"],
      logs: [
        `${install.sessionUnitPath} is not installed, so this machine starts no sessions; run threa-t3code-install --force`,
      ],
    })
  })

  test("should post the key its started sessions load as e2eKeys with its presence", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), "t3wake-keys-")), "e2e-keys")
    const { build, presence } = setup({
      sessionKeys: {
        scope: "host",
        store: "file",
        dir,
        legacyPath: join(dir, "bik-t3code.json"),
        instanceId: "t3-host",
        identitySeed: "threa_bk_synthetic",
      },
    })
    const { starter } = build()

    await starter.start()
    const stored = readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")))

    expect(presence.map((body) => body.e2eKeys)).toEqual([stored.map(({ keyId, publicKey }) => ({ keyId, publicKey }))])
    expect(stored).toHaveLength(1)
  })

  test("should write one record and start one unit for a startable session, and not again while it comes up", async () => {
    const { build, install, systemctl, reports, setStartable, advance } = setup()
    setStartable([SESSION])
    const { starter } = build()

    await starter.check()
    advance(SESSION_START_TIMEOUT_MS - 1_000)
    await starter.check()

    expect({ record: readSessionRecord(install, "brts_minted"), systemctl, reports }).toEqual({
      record: {
        instanceId: "brti_minted",
        runtimeSessionId: "brts_minted",
        rootStreamId: "stream_pad",
        startedAt: "2026-12-12T10:00:00.000Z",
      },
      systemctl: [["start", UNIT]],
      reports: [],
    })
  })

  test("should start a recorded session's unit on a message, and list for a session it does not know", async () => {
    const { build, install, systemctl, listings } = setup()
    writeSessionRecord(install, {
      instanceId: "brti_minted",
      runtimeSessionId: "brts_minted",
      rootStreamId: "stream_pad",
      startedAt: "2026-12-12T09:00:00.000Z",
    })
    const { waker } = build()

    await waker.nudge("brts_minted")
    await waker.nudge("brts_unknown")

    expect({ systemctl, listings }).toEqual({ systemctl: [["start", UNIT]], listings: ["t3-host-starter"] })
  })

  test("should report a session still listed after the timeout once with its error log, stop its unit and remove it", async () => {
    const { build, install, systemctl, reports, setStartable, advance } = setup()
    setStartable([SESSION])
    const { starter } = build()
    await starter.check()
    writeFileSync(join(sessionDir(install, "brts_minted"), "connector.error.log"), "starting\nNo T3 token\n")

    advance(SESSION_START_TIMEOUT_MS)
    await starter.check()
    setStartable([])
    await starter.check()

    expect({ reports, systemctl, sessionDirLeft: existsSync(sessionDir(install, "brts_minted")) }).toEqual({
      reports: [
        {
          instanceId: "brti_minted",
          runtimeSessionId: "brts_minted",
          message: "The session did not come up within 2 minutes.\n\n```\nstarting\nNo T3 token\n```",
        },
      ],
      systemctl: [
        ["start", UNIT],
        ["stop", "--no-block", UNIT],
      ],
      sessionDirLeft: false,
    })
  })

  test("should report a refused start once, stop its unit and leave no record", async () => {
    const { build, install, systemctl, reports, setStartable } = setup({ refuseStart: true })
    setStartable([SESSION])
    const { starter } = build()

    await starter.check()
    setStartable([])
    await starter.check()

    expect({ reports, systemctl, sessionDirLeft: existsSync(sessionDir(install, "brts_minted")) }).toEqual({
      reports: [
        {
          instanceId: "brti_minted",
          runtimeSessionId: "brts_minted",
          message: `Starting the session failed: Unit ${UNIT} not found.`,
        },
      ],
      systemctl: [
        ["start", UNIT],
        ["stop", "--no-block", UNIT],
      ],
      sessionDirLeft: false,
    })
  })

  test("should neither start again nor report a session a restarted waker finds still coming up", async () => {
    const { build, systemctl, reports, setStartable, advance } = setup()
    setStartable([SESSION])
    await build().starter.check()

    advance(30_000)
    const restarted = build().starter
    await restarted.check()
    const young = { systemctl: [...systemctl], reports: reports.length }
    advance(SESSION_START_TIMEOUT_MS)
    await restarted.check()

    expect({ young, reported: reports.map((report) => report.runtimeSessionId) }).toEqual({
      young: { systemctl: [["start", UNIT]], reports: 0 },
      reported: ["brts_minted"],
    })
  })

  const PROVIDERS: ProviderInfo[] = [
    {
      providerInstanceId: "provider",
      displayName: "Provider",
      models: [
        { id: "model-a", label: "Model A", options: [{ id: "reasoningEffort", values: ["low", "high"] }] },
        { id: "model-a-long" },
      ],
    },
  ]

  test("should advertise T3's models from the last refresh, and none while T3 cannot be read, logging that once", async () => {
    let reachable = true
    const { build, presence, logs } = setup({
      providers: async () => {
        if (!reachable) throw new Error("connect ECONNREFUSED")
        return PROVIDERS
      },
    })
    const { starter, refreshModels } = build()

    await refreshModels()
    await starter.start()
    reachable = false
    await refreshModels()
    await refreshModels()
    await starter.start()

    expect({ capabilities: presence.map((body) => body.capabilities), logs }).toEqual({
      capabilities: [
        {
          modelSuggestions: [
            { value: "provider::model-a", label: "Model A", description: "Provider", provider: "Provider" },
            { value: "provider::model-a-long", label: "model-a-long", description: "Provider", provider: "Provider" },
          ],
          sessionControlCommands: ["model"],
          supervisorHeld: true,
          sessionStarter: true,
        },
        { supervisorHeld: true, sessionStarter: true },
      ],
      logs: ["reading the T3 Code models failed: connect ECONNREFUSED; advertising none"],
    })
  })

  test("should advertise what a new session starts on, /thinking with its model's levels, and only /model for one without levels", async () => {
    const { build, install, presence } = setup({ providers: async () => PROVIDERS })
    const { starter, refreshModels } = build()
    mkdirSync(dirname(install.lastModelPath), { recursive: true })
    await refreshModels()

    writeFileSync(
      install.lastModelPath,
      JSON.stringify({
        model: { instanceId: "provider", model: "model-a", options: [{ id: "reasoningEffort", value: "high" }] },
      })
    )
    await starter.start()
    writeFileSync(install.lastModelPath, JSON.stringify({ model: { instanceId: "provider", model: "model-a-long" } }))
    await starter.start()

    const base = {
      supervisorHeld: true,
      sessionStarter: true,
      modelSuggestions: [
        { value: "provider::model-a", label: "Model A", description: "Provider", provider: "Provider" },
        { value: "provider::model-a-long", label: "model-a-long", description: "Provider", provider: "Provider" },
      ],
    }
    expect(presence.map((body) => body.capabilities)).toEqual([
      {
        ...base,
        sessionControlCommands: ["model", "thinking"],
        thinkingLevels: ["low", "high"],
        startModel: "provider::model-a",
        startThinkingLevel: "high",
      },
      { ...base, sessionControlCommands: ["model"], startModel: "provider::model-a-long" },
    ])
  })

  test("should record a picked model resolved as /model does, at the last-used thinking level, before starting the unit", async () => {
    const { build, install, systemctl, reports, setStartable } = setup({ providers: async () => PROVIDERS })
    mkdirSync(dirname(install.lastModelPath), { recursive: true })
    writeFileSync(
      install.lastModelPath,
      JSON.stringify({ model: { instanceId: "other", model: "model-z", options: [{ id: "effort", value: "high" }] } })
    )
    setStartable([{ ...SESSION, model: "provider::model-a" }])

    await build().starter.check()

    expect({ record: readSessionRecord(install, "brts_minted"), systemctl, reports }).toEqual({
      record: {
        instanceId: "brti_minted",
        runtimeSessionId: "brts_minted",
        rootStreamId: "stream_pad",
        startedAt: "2026-12-12T10:00:00.000Z",
        model: { instanceId: "provider", model: "model-a", options: [{ id: "reasoningEffort", value: "high" }] },
      },
      systemctl: [["start", UNIT]],
      reports: [],
    })
  })

  test("should report a pick T3 no longer offers as a failed start, without starting the unit or keeping a record", async () => {
    const { build, install, systemctl, reports, setStartable } = setup({ providers: async () => PROVIDERS })
    setStartable([{ ...SESSION, model: "provider::model-a-lo" }])

    await build().starter.check()

    expect({ reports, systemctl, sessionDirLeft: existsSync(sessionDir(install, "brts_minted")) }).toEqual({
      reports: [
        {
          instanceId: "brti_minted",
          runtimeSessionId: "brts_minted",
          message:
            'Starting the session failed: T3 Code cannot start on the picked model: No model matches "provider::model-a-lo".',
        },
      ],
      systemctl: [["stop", "--no-block", UNIT]],
      sessionDirLeft: false,
    })
  })
})
