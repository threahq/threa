import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runtimeKeyring, type RuntimeKeySettings } from "@threahq/bot-runtime-client"
import {
  createSessionStarter,
  SESSION_START_TIMEOUT_MS,
  STARTER_TICK_MS,
  type SessionStarterOptions,
  type StartableSession,
} from "./session-starter"

const SESSION: StartableSession = {
  rootStreamId: "stream_pad",
  instanceId: "brti_minted",
  runtimeSessionId: "brts_minted",
  runtimeKind: "t3code",
  displayName: "Scratch",
}

const STARTER_CAPABILITIES = { supervisorHeld: true, sessionStarter: true }

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`)
  }
}

function setup(overrides: Partial<SessionStarterOptions> = {}) {
  let now = 1_000_000
  const ticks: Array<{ ms: number; run: () => void; cancelled: boolean }> = []
  const presence: Array<Record<string, unknown>> = []
  const reports: Array<Record<string, unknown>> = []
  const listings: string[] = []
  let startable: StartableSession[] = []
  let reportError: Error | undefined
  const records = new Map<string, number>()
  const started: string[] = []
  const givenUp: string[] = []
  const starter = createSessionStarter({
    client: {
      updatePresence: async (body) => void presence.push(body),
      listStartableSessions: async (starterInstanceId) => {
        listings.push(starterInstanceId)
        return startable
      },
      reportSessionStartFailed: async (body) => {
        if (reportError) throw reportError
        reports.push(body)
      },
    },
    instanceId: "t3-host-starter",
    runtimeKind: "t3code",
    startedAt: (session) => records.get(session.runtimeSessionId),
    start: (session, at) => {
      records.set(session.runtimeSessionId, at)
      started.push(session.runtimeSessionId)
    },
    lastErrorLines: () => "boom: config missing",
    giveUp: (session) => {
      records.delete(session.runtimeSessionId)
      givenUp.push(session.runtimeSessionId)
    },
    log: () => {},
    clock: {
      now: () => now,
      every: (ms, run) => {
        const entry = { ms, run, cancelled: false }
        ticks.push(entry)
        return () => {
          entry.cancelled = true
        }
      },
    },
    ...overrides,
  })
  return {
    starter,
    presence,
    reports,
    listings,
    records,
    started,
    givenUp,
    ticks,
    advance: (ms: number) => {
      now += ms
    },
    setStartable: (sessions: StartableSession[]) => {
      startable = sessions
    },
    failReports: (error: Error | undefined) => {
      reportError = error
    },
  }
}

describe("createSessionStarter", () => {
  test("should post starter presence on start and on every tick, and post it offline on stop", async () => {
    const { starter, presence, ticks } = setup()

    await starter.start()
    ticks[0]!.run()
    await starter.check()
    await starter.stop()

    const available = {
      runtimeKind: "t3code",
      instanceId: "t3-host-starter",
      status: "available",
      acceptingInvocations: false,
      capabilities: STARTER_CAPABILITIES,
    }
    expect({ presence, tick: ticks.map(({ ms, cancelled }) => ({ ms, cancelled })) }).toEqual({
      presence: [available, available, { ...available, status: "offline" }],
      tick: [{ ms: STARTER_TICK_MS, cancelled: true }],
    })
  })

  test("should add the capabilities source's keys to each available heartbeat, read afresh each time", async () => {
    const lists = [[{ value: "provider::model-a" }], [{ value: "provider::model-b" }]]
    const { starter, presence, ticks } = setup({ capabilities: () => ({ modelSuggestions: lists.shift() }) })

    await starter.start()
    ticks[0]!.run()
    await starter.check()
    await starter.stop()

    expect(presence.map((body) => body.capabilities)).toEqual([
      { ...STARTER_CAPABILITIES, modelSuggestions: [{ value: "provider::model-a" }] },
      { ...STARTER_CAPABILITIES, modelSuggestions: [{ value: "provider::model-b" }] },
      STARTER_CAPABILITIES,
    ])
  })

  test("should keep the heartbeat going without the extra capabilities while their source throws, logging once", async () => {
    const logs: string[] = []
    let failing = true
    const { starter, presence, ticks } = setup({
      log: (message) => void logs.push(message),
      capabilities: () => {
        if (failing) throw new Error("catalog unreadable")
        return { modelSuggestions: [{ value: "provider::model-a" }] }
      },
    })

    await starter.start()
    ticks[0]!.run()
    await starter.check()
    failing = false
    ticks[0]!.run()
    await starter.check()

    expect({ capabilities: presence.map((body) => body.capabilities), logs }).toEqual({
      capabilities: [
        STARTER_CAPABILITIES,
        STARTER_CAPABILITIES,
        { ...STARTER_CAPABILITIES, modelSuggestions: [{ value: "provider::model-a" }] },
      ],
      logs: ["reading starter capabilities failed: catalog unreadable; posting without them"],
    })
  })

  describe("with the key settings started sessions use", () => {
    let dir: string
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "starter-keys-"))
    })
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true })
    })

    const settings = (overrides: Partial<RuntimeKeySettings> = {}): RuntimeKeySettings => ({
      scope: "host",
      store: "file",
      dir: join(dir, "e2e-keys"),
      legacyPath: join(dir, "bik-t3code.json"),
      instanceId: "t3-host-starter",
      identitySeed: "threa_bk_synthetic",
      ...overrides,
    })

    const AVAILABLE = {
      runtimeKind: "t3code",
      instanceId: "t3-host-starter",
      status: "available",
      acceptingInvocations: false,
      capabilities: STARTER_CAPABILITIES,
    }

    test.each(["host", "identity"] as const)(
      "should post the key a started session loads as e2eKeys on each available heartbeat when the scope is %s",
      async (scope) => {
        const { starter, presence, ticks } = setup({ sessionKeys: settings({ scope }) })

        await starter.start()
        ticks[0]!.run()
        await starter.check()
        await starter.stop()
        const [sessionKey] = await runtimeKeyring(settings({ scope, instanceId: SESSION.instanceId })).ensure()
        const e2eKeys = [{ keyId: sessionKey!.keyId, publicKey: sessionKey!.publicKey }]

        expect(presence).toEqual([
          { ...AVAILABLE, e2eKeys },
          { ...AVAILABLE, e2eKeys },
          { ...AVAILABLE, status: "offline" },
        ])
      }
    )

    test("should publish the machine's pre-keyring key a started session would adopt", async () => {
      const legacy = {
        publicKeyId: "bik_legacy",
        publicKey: "bGVnYWN5LXB1YmxpYw==",
        privateKey: "bGVnYWN5LXByaXZhdGU=",
      }
      writeFileSync(join(dir, "bik-t3code.json"), JSON.stringify(legacy))
      const { starter, presence } = setup({ sessionKeys: settings() })

      await starter.start()

      expect(presence).toEqual([
        { ...AVAILABLE, e2eKeys: [{ keyId: "bik_legacy", publicKey: "bGVnYWN5LXB1YmxpYw==" }] },
      ])
    })

    test.each(["instance", "stream"] as const)(
      "should publish no key and mint none when sessions hold their own %s key",
      async (scope) => {
        const logs: string[] = []
        const { starter, presence } = setup({ sessionKeys: settings({ scope }), log: (line) => void logs.push(line) })

        await starter.start()

        expect({ presence, minted: existsSync(join(dir, "e2e-keys")), logs }).toEqual({
          presence: [AVAILABLE],
          minted: false,
          logs: [`sessions started here each hold their own key (keyScope ${scope}); publishing none`],
        })
      }
    )

    test("should publish no key when a key path is relative", async () => {
      const logs: string[] = []
      const { starter, presence } = setup({
        sessionKeys: settings({ dir: "e2e-keys" }),
        log: (line) => void logs.push(line),
      })

      await starter.start()

      expect({ presence, logs }).toEqual({
        presence: [AVAILABLE],
        logs: ["a relative E2E key path resolves against each session's own working directory; publishing no key"],
      })
    })

    test("should keep the heartbeat going without keys when the key cannot be loaded, logging once", async () => {
      writeFileSync(join(dir, "e2e-keys"), "not a directory")
      const logs: string[] = []
      const { starter, presence, ticks } = setup({ sessionKeys: settings(), log: (line) => void logs.push(line) })

      await starter.start()
      ticks[0]!.run()
      await starter.check()

      expect({ presence, logs: logs.map((line) => line.split(":")[0]) }).toEqual({
        presence: [AVAILABLE, AVAILABLE],
        logs: ["loading the E2E key started sessions will hold failed"],
      })
    })
  })

  test("should start a listed session once and neither start nor report it again while it comes up", async () => {
    const { starter, started, reports, listings, setStartable, advance } = setup()
    setStartable([SESSION])

    await starter.start()
    advance(SESSION_START_TIMEOUT_MS - 1)
    await starter.check()

    expect({ started, reports, listings }).toEqual({
      started: ["brts_minted"],
      reports: [],
      listings: ["t3-host-starter", "t3-host-starter"],
    })
  })

  test("should report a session still listed after the timeout once, with its error lines, and give it up", async () => {
    const { starter, reports, givenUp, records, setStartable, advance } = setup()
    setStartable([SESSION])

    await starter.check()
    advance(SESSION_START_TIMEOUT_MS)
    await starter.check()
    setStartable([])
    await starter.check()

    expect({ reports, givenUp, records: [...records.keys()] }).toEqual({
      reports: [
        {
          instanceId: "brti_minted",
          runtimeSessionId: "brts_minted",
          message: "The session did not come up within 2 minutes.\n\n```\nboom: config missing\n```",
        },
      ],
      givenUp: ["brts_minted"],
      records: [],
    })
  })

  test("should report a start its supervisor already knows failed without waiting for the timeout", async () => {
    let failed = false
    const run = setup({ startFailed: () => failed })
    run.setStartable([SESSION])
    await run.starter.check()
    await run.starter.check()
    expect(run.reports).toEqual([])
    failed = true
    await run.starter.check()
    expect({ messages: run.reports.map((report) => report.message), givenUp: run.givenUp }).toEqual({
      messages: ["The session failed to start.\n\n```\nboom: config missing\n```"],
      givenUp: [SESSION.runtimeSessionId],
    })
  })

  test("should report a refused start immediately and give it up", async () => {
    const { starter, reports, givenUp, setStartable } = setup({
      start: () => {
        throw new Error("Unit threa-t3code-session@brts_minted.service not found.")
      },
      lastErrorLines: () => undefined,
    })
    setStartable([SESSION])

    await starter.check()

    expect({ reports, givenUp }).toEqual({
      reports: [
        {
          instanceId: "brti_minted",
          runtimeSessionId: "brts_minted",
          message: "Starting the session failed: Unit threa-t3code-session@brts_minted.service not found.",
        },
      ],
      givenUp: ["brts_minted"],
    })
  })

  test("should keep a refused start's report within Threa's 2000-character message limit when the error is long", async () => {
    const { starter, reports, setStartable } = setup({
      start: () => {
        throw new Error(`systemctl failed: ${"x".repeat(2500)}`)
      },
    })
    setStartable([SESSION])

    await starter.check()

    const message = String(reports[0]?.message)
    expect({ length: message.length, opening: message.slice(0, 47) }).toEqual({
      length: 2000,
      opening: "Starting the session failed: systemctl failed: ",
    })
  })

  test("should remember a start from before a restart, waiting while it is young and reporting it once it is late", async () => {
    const { starter, started, reports, records, setStartable, advance } = setup()
    setStartable([SESSION])
    records.set("brts_minted", 1_000_000 - 30_000)

    await starter.check()
    const young = { started: [...started], reports: reports.length }
    advance(SESSION_START_TIMEOUT_MS)
    await starter.check()

    expect({ young, started, reported: reports.map((report) => report.runtimeSessionId) }).toEqual({
      young: { started: [], reports: 0 },
      started: [],
      reported: ["brts_minted"],
    })
  })

  test("should keep a session that came up while it was being reported, and retry a report that did not reach Threa", async () => {
    const { starter, givenUp, records, setStartable, advance, failReports } = setup()
    setStartable([SESSION])
    await starter.check()
    advance(SESSION_START_TIMEOUT_MS)

    failReports(new HttpError(409))
    await starter.check()
    const cameUp = { givenUp: [...givenUp], recorded: records.has("brts_minted") }
    failReports(new HttpError(503))
    await starter.check()
    const unreachable = { givenUp: [...givenUp], recorded: records.has("brts_minted") }
    failReports(new HttpError(404))
    await starter.check()

    expect({ cameUp, unreachable, gone: { givenUp, recorded: records.has("brts_minted") } }).toEqual({
      cameUp: { givenUp: [], recorded: true },
      unreachable: { givenUp: [], recorded: true },
      gone: { givenUp: ["brts_minted"], recorded: false },
    })
  })

  test("should share one listing between overlapping checks and run one more for checks that arrived during it", async () => {
    const { starter, listings } = setup()

    await Promise.all([starter.check(), starter.check(), starter.check()])

    expect(listings).toEqual(["t3-host-starter", "t3-host-starter"])
  })
})
