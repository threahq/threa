import { describe, expect, test } from "bun:test"
import type { HarnessLink } from "@threahq/harness-client"
import { deriveClaudeRuntimeIdentity, piLaunchCommand } from "./spawners"
import type { ManagedAgent } from "./types"
import {
  defaultAgentIdentityResolver,
  findLocalClaudeChannelPane,
  parseClaudeChannelLaunch,
  parsePiLaunch,
  parseTmuxPanes,
  resolveManagedAgentPane,
  type LocalTmuxPane,
} from "./discovery"

function pane(overrides: Partial<LocalTmuxPane> = {}): LocalTmuxPane {
  return {
    sessionName: "1",
    windowName: "feature",
    windowId: "@7",
    paneId: "%8",
    panePid: 33336,
    cwd: "/Users/me/dev/threa.feature",
    startCommand:
      '"/Users/me/.local/bin/claude --name threa.feature --dangerously-load-development-channels server:threa-channel --dangerously-skip-permissions "',
    ...overrides,
  }
}

function link(overrides: Partial<HarnessLink> = {}): HarnessLink {
  return {
    runtimeKind: "claude-code-channel",
    runtimeSessionId: "ccs-real",
    instanceId: "cc-real",
    rootStreamId: "stream_real",
    worktree: "/Users/me/dev/threa.feature",
    pid: 33336,
    updatedAt: "2026-07-28T00:00:00.000Z",
    ...overrides,
  }
}

const noLinks = () => []

describe("parseTmuxPanes", () => {
  test("keeps live panes and their start command", () => {
    const input = [
      '0\t1\tfeature\t@7\t%8\t33336\t/Users/me/dev/threa.feature\t"claude --dangerously-load-development-channels server:threa-channel"',
      "1\t1\tdead\t@9\t%10\t99\t/tmp\tclaude",
      "",
    ].join("\n")

    expect(parseTmuxPanes(input)).toEqual([
      {
        sessionName: "1",
        windowName: "feature",
        windowId: "@7",
        paneId: "%8",
        panePid: 33336,
        cwd: "/Users/me/dev/threa.feature",
        startCommand: '"claude --dangerously-load-development-channels server:threa-channel"',
      },
    ])
  })
})

describe("parseClaudeChannelLaunch", () => {
  test("accepts direct and env-prefixed Claude channel launch forms", () => {
    expect(
      parseClaudeChannelLaunch(
        '"/Users/me/.local/bin/claude --name threa.feature --dangerously-load-development-channels server:threa-channel "'
      )
    ).toEqual({
      runtimeSessionId: undefined,
      name: "threa.feature",
      mcpConfig: undefined,
      skipPermissions: false,
    })
    expect(
      parseClaudeChannelLaunch(
        "env 'THREA_RUNTIME_SESSION_ID=ccs.explicit' /opt/bin/claude --dangerously-load-development-channels=server:threa-channel"
      )
    ).toEqual({ runtimeSessionId: "ccs-explicit", name: undefined, mcpConfig: undefined, skipPermissions: false })
  })

  test("rejects commands that only contain Claude channel tokens", () => {
    for (const command of [
      "echo claude --dangerously-load-development-channels server:threa-channel",
      "bash -c 'claude --dangerously-load-development-channels server:threa-channel'",
      "python claude --dangerously-load-development-channels server:threa-channel",
      "pi --session-id ccs-target --dangerously-load-development-channels server:threa-channel",
      "claude -- --dangerously-load-development-channels server:threa-channel",
    ]) {
      expect(parseClaudeChannelLaunch(command)).toBeUndefined()
    }
  })
})

describe("findLocalClaudeChannelPane", () => {
  test("matches a standalone helper launch by its cwd-derived runtime session id", () => {
    const candidate = pane()

    expect(deriveClaudeRuntimeIdentity(candidate.cwd, {}, "host-a").runtimeSessionId).toBe("ccs-4dca54f22ee90414")
    expect(findLocalClaudeChannelPane("ccs-4dca54f22ee90414", [candidate], {}, "host-a", noLinks)).toEqual(candidate)
  })

  test("prefers and normalizes the runtime session id explicitly recorded in the launch command", () => {
    const candidate = pane({
      startCommand:
        '"env THREA_INSTANCE_ID=cc-one THREA_RUNTIME_SESSION_ID=ccs.explicit claude --dangerously-load-development-channels server:threa-channel"',
    })

    expect(findLocalClaudeChannelPane("ccs-explicit", [candidate], {}, "other-host", noLinks)).toEqual(candidate)
  })

  test("refuses an ambiguous runtime identity", () => {
    expect(() =>
      findLocalClaudeChannelPane(
        "ccs-shared",
        [pane(), pane({ paneId: "%9", panePid: 44444, cwd: "/Users/me/dev/threa.other" })],
        { runtimeSessionId: "ccs-shared" },
        "host-a",
        noLinks
      )
    ).toThrow("multiple live unmanaged Claude channel panes match ccs-shared: %8, %9")
  })
})

describe("resolveManagedAgentPane", () => {
  const host = "host-a"
  const config = {}
  const agent = { runtime: "claude" as const, worktree: "/Users/me/dev/threa.feature" }

  test("a recycled window id pointing at another worktree is not this agent", () => {
    const resolved = resolveManagedAgentPane(
      { ...agent, tmuxWindowId: "@7", tmuxPaneId: "%8" },
      [pane({ cwd: "/Users/me/dev/threa.somebody-else", windowName: "somebody-else" })],
      config,
      host
    )
    expect(resolved).toEqual({ status: "missing" })
  })

  test("resolves by runtime session identity, ignoring stale recorded ids", () => {
    const live = pane({ windowId: "@42", paneId: "%43" })
    const resolved = resolveManagedAgentPane(
      {
        ...agent,
        runtimeSessionId: deriveClaudeRuntimeIdentity(live.cwd, config, host).runtimeSessionId,
        tmuxWindowId: "@7",
        tmuxPaneId: "%8",
      },
      [pane({ cwd: "/Users/me/dev/threa.other", windowId: "@7", paneId: "%8" }), live],
      config,
      host,
      noLinks
    )
    expect(resolved).toEqual({ status: "found", pane: live })
  })

  test("falls back to the worktree when no runtime session is recorded", () => {
    const live = pane({ windowId: "@42", paneId: "%43" })
    const resolved = resolveManagedAgentPane({ ...agent, tmuxWindowId: "@7" }, [live], config, host)
    expect(resolved).toEqual({ status: "found", pane: live })
  })

  test("two panes in one worktree with no matching id is ambiguous, not a guess", () => {
    const resolved = resolveManagedAgentPane(
      { ...agent, tmuxPaneId: "%99" },
      [pane(), pane({ paneId: "%9", windowId: "@8" })],
      config,
      host
    )
    expect(resolved).toEqual({
      status: "ambiguous",
      reason: "2 panes share /Users/me/dev/threa.feature and none matches the recorded ids",
    })
  })

  test("a row with neither identity nor worktree resolves as unverified, never as found", () => {
    const live = pane()
    expect(resolveManagedAgentPane({ runtime: "claude", tmuxPaneId: "%8" }, [live], config, host)).toEqual({
      status: "unverified",
      pane: live,
      reason: "only a recycled tmux id (%8) identifies this row — no runtime session or worktree recorded",
    })
    expect(resolveManagedAgentPane({ runtime: "claude", tmuxPaneId: "%404" }, [live], config, host)).toEqual({
      status: "missing",
    })
  })
})

describe("findLocalClaudeChannelPane ledger attestation", () => {
  test("a pane launched without THREA_ env is identified by its harness link record", () => {
    const candidate = pane()

    expect(deriveClaudeRuntimeIdentity(candidate.cwd, {}, "host-a").runtimeSessionId).not.toBe("ccs-real")
    expect(findLocalClaudeChannelPane("ccs-real", [candidate], {}, "host-a", () => [link()])).toEqual(candidate)
  })

  test("two records naming one worktree fall through to derivation rather than guessing", () => {
    const candidate = pane()
    const links = () => [link(), link({ runtimeSessionId: "ccs-rival", instanceId: "cc-rival" })]

    expect(findLocalClaudeChannelPane("ccs-real", [candidate], {}, "host-a", links)).toBeUndefined()
    expect(findLocalClaudeChannelPane("ccs-rival", [candidate], {}, "host-a", links)).toBeUndefined()
    expect(findLocalClaudeChannelPane("ccs-4dca54f22ee90414", [candidate], {}, "host-a", links)).toEqual(candidate)
  })
})

describe("defaultAgentIdentityResolver", () => {
  test("should keep a Pi row's recorded id when a Claude identity is minted for the same worktree", () => {
    const worktree = "/Users/me/dev/threa.shared"
    const resolve = defaultAgentIdentityResolver(
      [
        {
          runtimeSessionId: "ccs-minted",
          instanceId: "cc-minted",
          worktree,
          runtimeKind: "claude-code-channel",
          mintedAt: "2026-07-28T00:00:00.000Z",
          source: "mint",
        },
      ],
      []
    )
    const row = (runtime: ManagedAgent["runtime"], runtimeSessionId: string): ManagedAgent => ({
      id: `${runtime}-1`,
      name: "shared",
      runtime,
      status: "online",
      command: ["threa-harnessd", "spawn", runtime],
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      worktree,
      runtimeSessionId,
    })

    expect({ pi: resolve(row("pi", "pi-session-1")), claude: resolve(row("claude", "ccs-recorded")) }).toEqual({
      pi: "pi-session-1",
      claude: "ccs-minted",
    })
  })
})

describe("Pi pane discovery", () => {
  const started = "brss_01KYQ8V2M3N4P5Q6R7S8T9V0WX"
  const local = "123e4567-e89b-42d3-a456-426614174000"
  const piPane = (runtimeSessionId: string, paneId: string) =>
    pane({ paneId, cwd: "/tmp/scratch", startCommand: piLaunchCommand("/opt/pi", runtimeSessionId, "pi-instance") })

  test("should find the pane of a session Threa started as well as one Pi started with a UUID", () => {
    const panes = [piPane(started, "%1"), piPane(local, "%2")]
    const resolve = (runtimeSessionId: string) =>
      resolveManagedAgentPane({ runtime: "pi", runtimeSessionId }, panes, {}, "host", noLinks, () => [])

    expect([resolve(started), resolve(local)]).toEqual([
      { status: "found", pane: panes[0]! },
      { status: "found", pane: panes[1]! },
    ])
  })

  test("should not take an arbitrary session id for a Pi launch", () => {
    expect(parsePiLaunch(piLaunchCommand("/opt/pi", "brss_not-a-ulid", "pi-instance"))).toBeUndefined()
  })
})
