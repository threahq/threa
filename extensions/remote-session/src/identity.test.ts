import { describe, expect, test } from "bun:test"
import { deriveStableId, loadConfig, type ConnectorIdentity } from "./identity"

const IDENTITY: ConnectorIdentity = {
  idPrefix: "cc",
  sessionIdPrefix: "ccs",
  displayNamePrefix: "Claude Code",
  configPathHint: "~/.claude/threa-channel/config.json",
}

const ID_CHARSET = /^[A-Za-z0-9_-]+$/

describe("deriveStableId", () => {
  test("is deterministic for the same seed and prefixed", () => {
    const a = deriveStableId("cc", "host:/Users/kris/dev/threa")
    const b = deriveStableId("cc", "host:/Users/kris/dev/threa")
    expect(a).toBe(b)
    expect(a.startsWith("cc-")).toBe(true)
  })

  test("stays within the hello-schema charset and 64-char cap", () => {
    const id = deriveStableId("ccs", "kristoffers-mbp.lan:/Users/kris/dev/threa")
    expect(id).toMatch(ID_CHARSET)
    expect(id.length).toBeLessThanOrEqual(64)
  })
})

describe("loadConfig", () => {
  const base = { cwd: "/Users/kris/dev/threa", hostname: "host" }

  test("errors when required credentials are missing", () => {
    const result = loadConfig({ ...base, env: {} }, IDENTITY)
    expect("error" in result).toBe(true)
    if ("error" in result) {
      expect(result.error).toContain("THREA_WORKSPACE_ID")
      expect(result.error).toContain("THREA_API_KEY")
    }
  })

  test("resolves from env and derives stable ids", () => {
    const result = loadConfig(
      {
        ...base,
        env: { THREA_WORKSPACE_ID: "ws_1", THREA_API_KEY: "threa_bk_x" },
      },
      IDENTITY
    )
    expect("config" in result).toBe(true)
    if ("config" in result) {
      expect(result.config.workspaceId).toBe("ws_1")
      expect(result.config.apiKey).toBe("threa_bk_x")
      expect(result.config.baseUrl).toBe("https://app.threa.io")
      expect(result.config.instanceId).toMatch(ID_CHARSET)
      expect(result.config.runtimeSessionId).toMatch(ID_CHARSET)
      expect(result.config.permissionRelay).toBe(true)
      expect(result.config.coldStartIfArchived).toBe("replace")
      expect(result.config.coldStartIfMissing).toBe("create")
      expect(result.config.delegations).toBe(false)
      expect(result.config.traceMode).toBe("headline")
      // Same host+cwd resolves to the same scratchpad on the next launch.
      const again = loadConfig({ ...base, env: { THREA_WORKSPACE_ID: "ws_1", THREA_API_KEY: "threa_bk_x" } }, IDENTITY)
      if ("config" in again) expect(again.config.instanceId).toBe(result.config.instanceId)
    }
  })

  test("env overrides file values", () => {
    const result = loadConfig(
      {
        ...base,
        env: { THREA_WORKSPACE_ID: "ws_env", THREA_API_KEY: "threa_bk_env" },
        file: { workspaceId: "ws_file", apiKey: "threa_bk_file", baseUrl: "https://remote.threa.test" },
      },
      IDENTITY
    )
    if ("config" in result) {
      expect(result.config.workspaceId).toBe("ws_env")
      expect(result.config.baseUrl).toBe("https://remote.threa.test")
    }
  })

  test("allows a supervisor to force wait-only cold starts", () => {
    const result = loadConfig(
      {
        ...base,
        env: {
          THREA_WORKSPACE_ID: "ws_1",
          THREA_API_KEY: "threa_bk_x",
          THREA_COLD_START_IF_ARCHIVED: "wait",
          THREA_COLD_START_IF_MISSING: "error",
          THREA_EXPECTED_ROOT_STREAM_ID: "stream_expected",
        },
      },
      IDENTITY
    )
    expect("config" in result).toBe(true)
    if ("config" in result) {
      expect(result.config.coldStartIfArchived).toBe("wait")
      expect(result.config.coldStartIfMissing).toBe("error")
      expect(result.config.expectedRootStreamId).toBe("stream_expected")
    }
  })

  test("rejects an unsupported trace mode", () => {
    const result = loadConfig(
      {
        ...base,
        env: { THREA_WORKSPACE_ID: "ws_1", THREA_API_KEY: "threa_bk_x", THREA_TRACE_MODE: "everything" },
      },
      IDENTITY
    )
    expect(result).toEqual({ error: "Invalid traceMode: expected headline or commands." })
  })

  test("honors explicit instanceId / runtimeSessionId overrides", () => {
    const result = loadConfig(
      {
        ...base,
        env: {
          THREA_WORKSPACE_ID: "ws_1",
          THREA_API_KEY: "threa_bk_x",
          THREA_INSTANCE_ID: "my.instance",
          THREA_RUNTIME_SESSION_ID: "my.session",
        },
      },
      IDENTITY
    )
    if ("config" in result) {
      expect(result.config.instanceId).toBe("my-instance")
      expect(result.config.runtimeSessionId).toBe("my-session")
    }
  })
})
