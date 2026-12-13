import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import * as os from "node:os"
import { join } from "node:path"
import { loadT3Config, t3Install, writeSessionRecord } from "./config"
import { createT3Connector, type T3Connector } from "./connector"
import { Hibernation, hibernationDir, unitHibernation } from "./hibernation"
import { until } from "./t3.test-support"

const UNIT = "threa-t3-demo.service"

const quietHibernation = (dir: string) =>
  new Hibernation(
    dir,
    () => {},
    () => {}
  )

function recordingSystemctl() {
  const calls: string[][] = []
  return { calls, systemctl: (args: string[]) => void calls.push(args) }
}

type ArchivedScratchpad = undefined
type LinkAnswer = Record<string, unknown> | ArchivedScratchpad | "gone" | "unavailable"

function fakeThrea(link: () => LinkAnswer, archived: () => boolean, creates: unknown[]) {
  return Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url)
      if (request.method === "GET" && /\/streams\/[^/]+$/.test(url.pathname)) {
        return Response.json({
          data: { archivedAt: archived() ? "2026-01-01T00:00:00.000Z" : null, e2eEnabled: false },
        })
      }
      if (request.method === "POST" && url.pathname.endsWith("/bot-runtime/sessions")) {
        creates.push(await request.json())
        const data = link()
        if (data === "gone") {
          return Response.json(
            { code: "RUNTIME_SESSION_NOT_FOUND", error: "No runtime session link exists for this identity" },
            { status: 409 }
          )
        }
        if (data === "unavailable") return Response.json({ error: "Service unavailable" }, { status: 503 })
        return data
          ? Response.json({ data })
          : Response.json(
              { code: "SCRATCHPAD_ARCHIVED", error: "The linked scratchpad is archived; unarchive it to reattach" },
              { status: 409 }
            )
      }
      return Response.json({ error: "not faked" }, { status: 404 })
    },
  })
}

const running: Array<{ connector: T3Connector; server: ReturnType<typeof Bun.serve> }> = []
afterEach(async () => {
  for (const { connector, server } of running.splice(0)) {
    await connector.shutdown()
    server.stop(true)
  }
})

const SESSION = {
  instanceId: "t3i_started",
  runtimeSessionId: "t3s_started",
  rootStreamId: "stream_root",
  startedAt: "2026-12-12T10:00:00.000Z",
}

function startConnector(options: {
  unit?: string
  link: () => LinkAnswer
  archived?: () => boolean
  hibernatedRoot?: string
  startedSession?: boolean
}) {
  const home = mkdtempSync(join(os.tmpdir(), "t3hib-"))
  const install = t3Install(home)
  mkdirSync(install.workDir, { recursive: true })
  if (options.startedSession) writeSessionRecord(install, SESSION)
  const creates: Array<Record<string, unknown>> = []
  const server = fakeThrea(options.link, options.archived ?? (() => false), creates)
  const loaded = loadT3Config({
    env: {
      THREA_WORKSPACE_ID: "ws_test",
      THREA_API_KEY: "threa_bk_test",
      THREA_BASE_URL: `http://127.0.0.1:${server.port}`,
      THREA_POLL_MS: "1000",
      ...(options.unit ? { THREA_T3CODE_UNIT: options.unit } : {}),
      ...(options.startedSession ? { THREA_T3CODE_SESSION: SESSION.runtimeSessionId } : {}),
    },
    cwd: install.workDir,
    hostname: "host",
    install,
  })
  if ("error" in loaded) throw new Error(loaded.error)
  writeFileSync(
    install.tokenPath,
    JSON.stringify({ accessToken: "t3", access: "full-access", url: loaded.config.t3.url })
  )
  const dir = join(home, "hibernating")
  const { calls, systemctl } = recordingSystemctl()
  if (options.hibernatedRoot) {
    quietHibernation(dir).hibernate({
      unit: options.unit ?? UNIT,
      runtimeSessionId: loaded.config.runtimeSessionId,
      rootStreamId: options.hibernatedRoot,
    })
  }
  const hibernation = new Hibernation(dir, systemctl, () => {})
  const logs: string[] = []
  const connector = createT3Connector(loaded.config, {
    hibernation,
    archiveGraceMs: 200,
    fetch: async () => new Response("", { status: 503 }),
    log: (message) => logs.push(message),
  })
  running.push({ connector, server })
  return {
    connector,
    hibernation,
    calls,
    logs,
    creates,
    runtimeSessionId: loaded.config.runtimeSessionId,
    workDir: loaded.config.install.workDir,
  }
}

describe("a connector run as a unit", () => {
  test("hibernates when its scratchpad is already archived at start, keeping the root an earlier hibernation knew", async () => {
    const { connector, hibernation, calls, runtimeSessionId } = startConnector({
      unit: UNIT,
      link: () => undefined,
      hibernatedRoot: "stream_root",
    })

    await connector.start()
    await until(() => calls.length > 1)

    expect({ records: hibernation.list(), calls }).toEqual({
      records: [{ unit: UNIT, runtimeSessionId, rootStreamId: "stream_root" }],
      calls: [
        ["disable", UNIT],
        ["stop", "--no-block", UNIT],
      ],
    })
  })

  test("woken, it links only the scratchpad it hibernated on, then enables its unit and drops the record", async () => {
    const { connector, hibernation, calls, creates } = startConnector({
      unit: UNIT,
      hibernatedRoot: "stream_root",
      link: () => ({
        linkId: "brsl_1",
        rootStreamId: "stream_root",
        activeStreamId: "stream_root",
        runtimeSessionId: "ignored",
        streamUrlPath: "/w/ws_test/s/stream_root",
      }),
    })

    await connector.start()

    expect({
      records: hibernation.list(),
      calls,
      link: { ifArchived: creates[0]?.ifArchived, ifMissing: creates[0]?.ifMissing },
    }).toEqual({ records: [], calls: [["enable", UNIT]], link: { ifArchived: "wait", ifMissing: "error" } })
  })

  test("archived while linked, it hibernates on the linked root once the grace runs out", async () => {
    let archived = false
    const { connector, hibernation, calls, runtimeSessionId } = startConnector({
      unit: UNIT,
      archived: () => archived,
      link: () =>
        archived
          ? undefined
          : {
              linkId: "brsl_1",
              rootStreamId: "stream_live",
              activeStreamId: "stream_live",
              runtimeSessionId: "ignored",
              streamUrlPath: "/w/ws_test/s/stream_live",
            },
    })

    await connector.start()
    archived = true
    await until(() => calls.length > 1)

    expect({ records: hibernation.list(), calls }).toEqual({
      records: [{ unit: UNIT, runtimeSessionId, rootStreamId: "stream_live" }],
      calls: [
        ["disable", UNIT],
        ["stop", "--no-block", UNIT],
      ],
    })
  })
})

describe("a started session run from the template unit", () => {
  const SESSION_UNIT = "threa-t3code-session@t3s_started.service"
  const LINK = {
    linkId: "brsl_1",
    rootStreamId: "stream_root",
    activeStreamId: "stream_root",
    runtimeSessionId: "t3s_started",
    streamUrlPath: "/w/ws_test/s/stream_root",
  }
  const resumes = (creates: Array<Record<string, unknown>>) =>
    creates.map(({ instanceId, runtimeSessionId, runtimeKind, ifMissing }) => ({
      instanceId,
      runtimeSessionId,
      runtimeKind,
      ifMissing,
    }))
  const RESUME = {
    instanceId: "t3i_started",
    runtimeSessionId: "t3s_started",
    runtimeKind: "t3code",
    ifMissing: "error",
  }

  test("should stop its unit once and remove its directory when the server no longer has its link", async () => {
    const { connector, hibernation, calls, creates, workDir } = startConnector({
      unit: SESSION_UNIT,
      startedSession: true,
      hibernatedRoot: "stream_root",
      link: () => "gone",
    })

    await connector.start()
    await until(() => creates.length > 1)

    expect({
      calls,
      records: hibernation.list(),
      sessionDirLeft: existsSync(workDir),
      creates: resumes(creates),
    }).toEqual({
      calls: [["stop", "--no-block", SESSION_UNIT]],
      records: [],
      sessionDirLeft: false,
      creates: [RESUME, RESUME],
    })
  })

  test("should keep retrying without stopping when linking fails for another reason", async () => {
    const { connector, calls, creates, workDir } = startConnector({
      unit: SESSION_UNIT,
      startedSession: true,
      link: () => "unavailable",
    })

    await connector.start()
    await until(() => creates.length > 1)

    expect({ calls, sessionDirLeft: existsSync(workDir) }).toEqual({ calls: [], sessionDirLeft: true })
  })

  test("should hibernate on an archived scratchpad by stopping its unit without disabling it", async () => {
    const { connector, hibernation, calls, runtimeSessionId } = startConnector({
      unit: SESSION_UNIT,
      startedSession: true,
      link: () => undefined,
    })

    await connector.start()
    await until(() => calls.length > 0)

    expect({ records: hibernation.list(), calls }).toEqual({
      records: [{ unit: SESSION_UNIT, runtimeSessionId, rootStreamId: "stream_root" }],
      calls: [["stop", "--no-block", SESSION_UNIT]],
    })
  })

  test("should link again when woken after a restore and drop its record without enabling its unit", async () => {
    const { connector, hibernation, calls, creates } = startConnector({
      unit: SESSION_UNIT,
      startedSession: true,
      hibernatedRoot: "stream_root",
      link: () => LINK,
    })

    await connector.start()

    expect({ records: hibernation.list(), calls, creates: resumes(creates) }).toEqual({
      records: [],
      calls: [],
      creates: [RESUME],
    })
  })
})

describe("an idle started session stopping its unit", () => {
  const SESSION_UNIT = "threa-t3code-session@t3s_started.service"

  test("should stop its unit without disabling it or leaving a record, logging why", () => {
    const dir = mkdtempSync(join(os.tmpdir(), "t3hib-idle-"))
    const { calls, systemctl } = recordingSystemctl()
    const store = new Hibernation(dir, systemctl, () => {})
    const logs: string[] = []

    const stopped = unitHibernation(store, SESSION_UNIT, "t3s_started", (line) => logs.push(line), false).stopIdle(
      "stream_root"
    )

    expect({ stopped, records: store.list(), calls, logs }).toEqual({
      stopped: true,
      records: [],
      calls: [["stop", "--no-block", SESSION_UNIT]],
      logs: [`stopping ${SESSION_UNIT} until scratchpad stream_root is used`],
    })
  })

  test("should report a refused stop, so the connector stays up and holds its presence", () => {
    const dir = mkdtempSync(join(os.tmpdir(), "t3hib-idle-"))
    const store = new Hibernation(
      dir,
      () => {
        throw new Error("Failed to connect to bus")
      },
      () => {}
    )

    const stopped = unitHibernation(store, SESSION_UNIT, "t3s_started", () => {}, false).stopIdle("stream_root")

    expect(stopped).toBe(false)
  })
})

describe("hibernationDir", () => {
  test("should resolve under the account home from userInfo when HOME is overridden for the unit", () => {
    const userInfo = spyOn(os, "userInfo").mockReturnValue({ homedir: "/home/account" } as ReturnType<
      typeof os.userInfo
    >)
    const homedir = spyOn(os, "homedir").mockReturnValue("/tmp/unit-home")
    const previousHome = process.env.HOME
    process.env.HOME = "/tmp/unit-home"
    try {
      expect(hibernationDir()).toBe("/home/account/.threa/t3code-remote/hibernating")
    } finally {
      process.env.HOME = previousHome
      userInfo.mockRestore()
      homedir.mockRestore()
    }
  })
})
