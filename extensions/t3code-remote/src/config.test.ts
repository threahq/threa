import { describe, expect, spyOn, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import * as os from "node:os"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sessionKeySettings } from "@threahq/remote-session"
import {
  DEFAULT_T3_URL,
  loadT3Config,
  loadT3Settings,
  readJsonFile,
  t3Install,
  writeSessionRecord,
  type SessionRecord,
} from "./config"

const BASE_ENV = { THREA_WORKSPACE_ID: "ws_1", THREA_API_KEY: "threa_bk_test" }
const INSTALL = t3Install("/home/u")

describe("loadT3Settings", () => {
  test("env wins over the file, and a blank env value falls through to it", () => {
    const file = { t3Url: "http://from-file:1/", t3ProjectId: "project_file", t3Access: "auto", t3AutoLogin: true }
    expect([
      loadT3Settings(
        {
          T3CODE_URL: "http://127.0.0.1:20800/",
          T3CODE_PROJECT_ID: "project_env",
          T3CODE_ACCESS: "auto-accept-edits",
          T3CODE_AUTO_LOGIN: "0",
        },
        file
      ),
      loadT3Settings({ T3CODE_URL: " ", T3CODE_ACCESS: "", T3CODE_AUTO_LOGIN: " " }, file),
    ]).toEqual([
      {
        settings: {
          url: "http://127.0.0.1:20800",
          projectId: "project_env",
          access: "auto-accept-edits",
          autoLogin: false,
        },
      },
      { settings: { url: "http://from-file:1", projectId: "project_file", access: "auto", autoLogin: true } },
    ])
  })

  test("rejects an unknown access mode", () => {
    expect(loadT3Settings({}, { t3Access: "yolo" })).toEqual({
      error: "Invalid t3Access: expected one of approval-required, auto-accept-edits, auto, full-access.",
    })
  })
})

describe("loadT3Config", () => {
  test("adds the T3 block and runs turns from the work dir", () => {
    const result = loadT3Config({ env: BASE_ENV, cwd: "/home/dev/project", hostname: "box", install: INSTALL })
    if ("error" in result) throw new Error(result.error)
    expect({
      t3: result.config.t3,
      localCwd: result.config.localCwd,
      instance: result.config.instanceId.startsWith("t3-"),
      displayName: result.config.displayName,
    }).toEqual({
      t3: { url: DEFAULT_T3_URL, access: "full-access", autoLogin: false },
      localCwd: "/home/u/.threa/t3code-remote/work",
      instance: true,
      displayName: "T3 Code - project",
    })
  })
})

describe("loadT3Config for a started session", () => {
  const record = {
    instanceId: "t3i_session",
    runtimeSessionId: "t3s_started",
    rootStreamId: "stream_scratch",
    startedAt: "2026-12-12T10:00:00.000Z",
  }

  function startedSession(env: Record<string, string> = {}, recorded: SessionRecord = record) {
    const install = t3Install(mkdtempSync(join(tmpdir(), "t3-session-config-")))
    writeSessionRecord(install, recorded)
    const result = loadT3Config({
      env: { ...BASE_ENV, THREA_T3CODE_UNIT: "threa-t3code-session@t3s_started.service", ...env },
      cwd: install.workDir,
      hostname: "box",
      install,
      file: { t3ProjectId: "project_file" },
    })
    return { install, result }
  }

  test("should link only the recorded session from its own directory with no project when the machine names one", () => {
    const { install, result } = startedSession({
      THREA_T3CODE_SESSION: "t3s_started",
      T3CODE_PROJECT_ID: "project_env",
      THREA_INSTANCE_ID: "t3_machine",
      THREA_RUNTIME_SESSION_ID: "t3s_machine",
      THREA_COLD_START_IF_ARCHIVED: "replace",
      THREA_DELEGATIONS: "1",
      THREA_E2E: "1",
    })
    if ("error" in result) throw new Error(result.error)
    const dir = join(install.sessionsDir, "t3s_started")

    expect({
      instanceId: result.config.instanceId,
      runtimeSessionId: result.config.runtimeSessionId,
      expectedRootStreamId: result.config.expectedRootStreamId,
      coldStartIfArchived: result.config.coldStartIfArchived,
      coldStartIfMissing: result.config.coldStartIfMissing,
      delegations: result.config.delegations,
      e2e: result.config.e2e,
      startedSession: result.config.startedSession,
      systemdUnit: result.config.systemdUnit,
      t3: result.config.t3,
      localCwd: result.config.localCwd,
      install: { ...result.config.install, identity: undefined },
    }).toEqual({
      instanceId: "t3i_session",
      runtimeSessionId: "t3s_started",
      expectedRootStreamId: "stream_scratch",
      coldStartIfArchived: "wait",
      coldStartIfMissing: "error",
      delegations: false,
      e2e: false,
      startedSession: true,
      systemdUnit: "threa-t3code-session@t3s_started.service",
      t3: { url: DEFAULT_T3_URL, access: "full-access", autoLogin: false },
      localCwd: dir,
      install: { ...install, workDir: dir, logDir: dir, identity: undefined },
    })
  })

  test("should carry the recorded pick as the session's model, and none when the record has none", () => {
    const model = { instanceId: "provider", model: "model-a", options: [{ id: "reasoningEffort", value: "high" }] }
    const picked = startedSession({ THREA_T3CODE_SESSION: "t3s_started" }, { ...record, model }).result
    const unpicked = startedSession({ THREA_T3CODE_SESSION: "t3s_started" }).result
    if ("error" in picked) throw new Error(picked.error)
    if ("error" in unpicked) throw new Error(unpicked.error)

    expect([picked.config.startedModel, "startedModel" in unpicked.config]).toEqual([model, false])
  })

  test("should give a started session the E2E key settings of the waker that starts it", () => {
    const keyEnv = { THREA_E2E_KEY_SCOPE: "identity", THREA_E2E_KEY_STORE: "file", THREA_BIK_PATH: "/keys/bik.json" }
    const { install, result: started } = startedSession({ ...keyEnv, THREA_T3CODE_SESSION: "t3s_started" })
    const waker = loadT3Config({
      env: { ...BASE_ENV, ...keyEnv },
      cwd: install.workDir,
      hostname: "box",
      install,
      file: { t3ProjectId: "project_file" },
    })
    if ("error" in started) throw new Error(started.error)
    if ("error" in waker) throw new Error(waker.error)
    const { instanceId: _session, ...sessionKeys } = sessionKeySettings(started.config, "t3code")
    const { instanceId: _waker, ...wakerKeys } = sessionKeySettings(waker.config, "t3code")
    const expected = {
      scope: "identity",
      store: "file",
      dir: join(os.homedir(), ".threa", "e2e-keys"),
      legacyPath: "/keys/bik.json",
      identitySeed: BASE_ENV.THREA_API_KEY,
    } as const

    expect({ session: sessionKeys, waker: wakerKeys }).toEqual({ session: expected, waker: expected })
  })

  test("should refuse to start when the session has no record", () => {
    const { install, result } = startedSession({ THREA_T3CODE_SESSION: "t3s_other" })

    expect(result).toEqual({ error: `No session record in ${join(install.sessionsDir, "t3s_other")}.` })
  })

  test("should refuse a session id outside the id alphabet", () => {
    expect(startedSession({ THREA_T3CODE_SESSION: "../work" }).result).toEqual({
      error: 'Invalid session id "../work"',
    })
  })

  test("should keep a connector without the session switch on the machine's project and ids", () => {
    const { result } = startedSession({ THREA_INSTANCE_ID: "t3_machine" })
    if ("error" in result) throw new Error(result.error)

    expect({
      instanceId: result.config.instanceId,
      projectId: result.config.t3.projectId,
      startedSession: result.config.startedSession,
    }).toEqual({ instanceId: "t3_machine", projectId: "project_file", startedSession: undefined })
  })
})

describe("t3Install", () => {
  test("should keep sessions and the last-used model under the account home when HOME is overridden", () => {
    const userInfo = spyOn(os, "userInfo").mockReturnValue({ homedir: "/home/account" } as ReturnType<
      typeof os.userInfo
    >)
    const homedir = spyOn(os, "homedir").mockReturnValue("/tmp/unit-home")
    try {
      const install = t3Install()
      expect({
        workDir: install.workDir,
        sessionsDir: install.sessionsDir,
        lastModelPath: install.lastModelPath,
        accountStatePath: install.accountStatePath,
      }).toEqual({
        workDir: "/tmp/unit-home/.threa/t3code-remote/work",
        sessionsDir: "/home/account/.threa/t3code-remote/sessions",
        lastModelPath: "/home/account/.threa/t3code-remote/last-model.json",
        accountStatePath: "/home/account/.threa/t3code-remote/work/threads.json",
      })
    } finally {
      userInfo.mockRestore()
      homedir.mockRestore()
    }
  })
})

describe("readJsonFile", () => {
  test("should throw when the state file holds invalid JSON", () => {
    const damaged = join(mkdtempSync(join(tmpdir(), "t3-state-")), "threads.json")
    writeFileSync(damaged, '{"threads": {"stream_1": "thr')

    expect(() => readJsonFile(damaged)).toThrow(`Could not read ${damaged}`)
  })
})
