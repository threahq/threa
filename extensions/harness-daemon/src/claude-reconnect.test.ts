import { describe, expect, test } from "bun:test"
import { parseClaudeLaunch, type LocalTmuxPane } from "./discovery"
import { resolveClaudeNativeSession, type ClaudeRegistryDeps } from "./claude-registry"
import { reconnectClaude, type ReconnectDeps } from "./reconnect"
import type { ManagedAgent } from "./types"

const RUNTIME = "ccs-runtime"
const NATIVE = "123e4567-e89b-42d3-a456-426614174000"
const CWD = "/work/feature"
const START = "Wed Jul 22 18:13:08 2026"
const COMMAND = `env THREA_INSTANCE_ID=cc-one THREA_RUNTIME_SESSION_ID=${RUNTIME} THREA_DISPLAY_NAME=Claude THREA_COLD_START_IF_ARCHIVED=create THREA_COLD_START_IF_MISSING=replace THREA_EXPECTED_ROOT_STREAM_ID=stream_one /opt/claude --name threa.feature --mcp-config /tmp/threa.json --dangerously-load-development-channels server:threa-channel --dangerously-skip-permissions`

function pane(overrides: Partial<LocalTmuxPane> = {}): LocalTmuxPane {
  return {
    sessionName: "agents",
    windowName: "feature",
    windowId: "@7",
    paneId: "%8",
    panePid: 1234,
    cwd: CWD,
    startCommand: COMMAND,
    ...overrides,
  }
}

function registry(overrides: Record<string, unknown> = {}, exists = true): ClaudeRegistryDeps {
  const row = {
    pid: 1234,
    sessionId: NATIVE,
    cwd: CWD,
    procStart: START,
    name: "threa.feature",
    status: "idle",
    ...overrides,
  }
  return {
    home: "/home/test",
    read: () => JSON.stringify(row),
    exists: () => exists,
    canonical: (path) => path,
    processStart: () => START,
  }
}

function agent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  return {
    id: "claude-1",
    name: "feature",
    runtime: "claude",
    status: "online",
    worktree: CWD,
    tmuxPaneId: "%8",
    instanceId: "cc-one",
    runtimeSessionId: RUNTIME,
    command: [],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    ...overrides,
  }
}

function deps(overrides: Partial<ReconnectDeps> = {}): ReconnectDeps & { calls: string[][]; bootKeys: string[][] } {
  const calls: string[][] = []
  const bootKeys: string[][] = []
  let paneReads = 0
  return {
    calls,
    bootKeys,
    claudeBoot: { capture: () => "❯ ", keys: (_pane, keys) => void bootKeys.push(keys) },
    inventory: () => [agent()],
    panes: () => (++paneReads < 3 ? [pane()] : [pane({ panePid: 5678, startCommand: "claude --resume native" })]),
    piConfig: () => ({}),
    piLink: () => undefined,
    claudeConfig: () => ({ workspaceId: "ws", apiKey: "key" }),
    links: () => [],
    claudeRegistry: {
      ...registry(),
      read: (path) =>
        JSON.stringify({
          pid: path.endsWith("5678.json") ? 5678 : 1234,
          sessionId: NATIVE,
          cwd: CWD,
          procStart: START,
          name: "threa.feature",
          status: "idle",
        }),
    },
    preflight: async () => ({ status: "linked", rootStreamId: "stream_one" }),
    isRegularFile: () => true,
    respawn: (target, cwd, command) => calls.push([target, cwd, command]),
    sleep: async () => undefined,
    ...overrides,
  }
}

describe("parseClaudeLaunch", () => {
  test("accepts managed, standalone, and named global-channel forms", () => {
    expect(parseClaudeLaunch(COMMAND)).toMatchObject({
      executable: "/opt/claude",
      name: "threa.feature",
      channel: "threa-channel",
      mcpConfig: "/tmp/threa.json",
      skipPermissions: true,
    })
    expect(
      parseClaudeLaunch("claude --name threa.feature --dangerously-load-development-channels server:threa-channel")
    ).toMatchObject({
      name: "threa.feature",
      channel: "threa-channel",
      mcpConfig: undefined,
    })
    expect(
      parseClaudeLaunch(`claude --resume ${NATIVE} --dangerously-load-development-channels server:threa-channel`)
    ).toMatchObject({ resumeSessionId: NATIVE, channel: "threa-channel" })
  })
})

describe("resolveClaudeNativeSession", () => {
  test("validates exact live registry and force policy", () => {
    expect(resolveClaudeNativeSession(1234, CWD, "threa.feature", false, registry()).sessionId).toBe(NATIVE)
    expect(() => resolveClaudeNativeSession(1234, CWD, "threa.feature", false, registry({ status: "busy" }))).toThrow(
      "use --force"
    )
    expect(resolveClaudeNativeSession(1234, CWD, "threa.feature", true, registry({ status: "busy" })).status).toBe(
      "busy"
    )
  })
})

describe("reconnectClaude", () => {
  test("reconnects a pane whose identity only the ledger attests", async () => {
    // The pane this whole stack is about: launched without THREA_* env, so the
    // hostname derivation yields an id that is not the one recorded for it.
    // Finding the pane through the ledger and then re-deriving to check it
    // rejected the very session the ledger had just identified.
    const attested = "ccs-attested"
    const bare = `/opt/claude --name threa.feature --mcp-config /tmp/threa.json --dangerously-load-development-channels server:threa-channel`
    let paneReads = 0
    const d = deps({
      inventory: () => [],
      panes: () => (++paneReads < 3 ? [pane({ startCommand: bare })] : [pane({ panePid: 5678, startCommand: bare })]),
      links: () => [
        {
          runtimeKind: "claude-code-channel",
          runtimeSessionId: attested,
          instanceId: "cc-attested",
          rootStreamId: "stream_one",
          worktree: CWD,
          pid: 1234,
          updatedAt: "2026-07-28T00:00:00.000Z",
        },
      ],
    })

    await reconnectClaude({ runtimeSessionId: attested, rootStreamId: "stream_one" }, d)

    expect(d.calls).toHaveLength(1)
    expect(d.calls[0]![2]).toContain(`THREA_RUNTIME_SESSION_ID=${attested}`)
    expect(d.calls[0]![2]).toContain("THREA_INSTANCE_ID=cc-attested")
  })

  test("preflights and resumes exact native UUID with supported policy", async () => {
    const d = deps()
    await reconnectClaude({ runtimeSessionId: RUNTIME, rootStreamId: "stream_one" }, d)
    expect(d.calls).toHaveLength(1)
    expect(d.calls[0]).toEqual([
      "%8",
      CWD,
      `'env' 'THREA_DISPLAY_NAME=Claude' 'THREA_INSTANCE_ID=cc-one' 'THREA_RUNTIME_SESSION_ID=${RUNTIME}' 'THREA_COLD_START_IF_ARCHIVED=wait' 'THREA_COLD_START_IF_MISSING=error' 'THREA_EXPECTED_ROOT_STREAM_ID=stream_one' '/opt/claude' '--resume' '${NATIVE}' '--name' 'threa.feature' '--mcp-config' '/tmp/threa.json' '--autocompact' '200k' '--dangerously-load-development-channels' 'server:threa-channel' '--dangerously-skip-permissions'`,
    ])
  })

  test("refuses to relaunch when the pane's stop-hook settings file is gone", async () => {
    const launched = COMMAND.replace(
      "--mcp-config /tmp/threa.json",
      "--mcp-config /tmp/threa.json --settings /tmp/threa.settings.json"
    )
    const d = deps({
      panes: () => [pane({ startCommand: launched })],
      isRegularFile: (path) => !path.endsWith(".settings.json"),
    })

    await expect(reconnectClaude({ runtimeSessionId: RUNTIME, rootStreamId: "stream_one" }, d)).rejects.toThrow(
      "Claude settings file is not an existing regular file: /tmp/threa.settings.json"
    )
    expect(d.calls).toEqual([])
  })

  test("rejects generated resume UUID mismatch before preflight and leaves pane untouched", async () => {
    let preflights = 0
    const other = "223e4567-e89b-42d3-a456-426614174000"
    const d = deps({
      panes: () => [pane({ startCommand: COMMAND.replace("/opt/claude", `/opt/claude --resume ${other}`) })],
      preflight: async () => {
        preflights += 1
        return { status: "linked", rootStreamId: "stream_one" }
      },
    })

    await expect(reconnectClaude({ runtimeSessionId: RUNTIME, rootStreamId: "stream_one" }, d)).rejects.toThrow(
      "resume UUID does not match"
    )
    expect({ preflights, respawns: d.calls.length }).toEqual({ preflights: 0, respawns: 0 })
  })

  test("post-respawn verification requires same UUID and never fresh-falls back", async () => {
    const d = deps({
      claudeRegistry: {
        ...registry(),
        read: (path) =>
          JSON.stringify({
            pid: path.endsWith("5678.json") ? 5678 : 1234,
            sessionId: path.endsWith("5678.json") ? "223e4567-e89b-42d3-a456-426614174000" : NATIVE,
            cwd: CWD,
            procStart: START,
            name: "threa.feature",
            status: "idle",
          }),
      },
    })
    await expect(reconnectClaude({ runtimeSessionId: RUNTIME, rootStreamId: "stream_one" }, d)).rejects.toThrow(
      "did not verify"
    )
    expect(d.calls).toHaveLength(1)
  })
})
