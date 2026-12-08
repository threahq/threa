import { describe, expect, test } from "bun:test"
import type { HarnessLink } from "@threahq/harness-client"
import { adoptClaudeSessionUnlocked, type AdoptDeps, type AdoptOptions } from "./adopt"
import { resolveClaudeTranscript, type ClaudeDiskDeps } from "./claude-registry"
import { parseClaudeLaunch, type LocalTmuxPane } from "./discovery"
import { claudeLaunchArgs, claudeLaunchCommand, deriveClaudeRuntimeIdentity } from "./spawners"
import type { ManagedAgent } from "./types"

const CWD = "/Users/me/dev/slopenv"
const ROOT = "stream_01KYHVWXR862XKKND7SPZARH8K"
const NATIVE = "a65ee6cf-e1a5-44e3-842b-f9977f0907f7"
const START = "Tue Jul 28 09:43:27 2026"
const IDENTITY = deriveClaudeRuntimeIdentity(CWD)
const RUNTIME = IDENTITY.runtimeSessionId
const COMMAND = `env THREA_INSTANCE_ID=${IDENTITY.instanceId} THREA_RUNTIME_SESSION_ID=${RUNTIME} THREA_DISPLAY_NAME=CC claude --name slopenv --dangerously-load-development-channels server:threa-channel --dangerously-skip-permissions`

function pane(overrides: Partial<LocalTmuxPane> = {}): LocalTmuxPane {
  return {
    sessionName: "1",
    windowName: "claude-slopenv",
    windowId: "@204",
    paneId: "%211",
    panePid: 34341,
    cwd: CWD,
    startCommand: COMMAND,
    ...overrides,
  }
}

function link(overrides: Partial<HarnessLink> = {}): HarnessLink {
  return {
    runtimeKind: "claude-code-channel",
    runtimeSessionId: RUNTIME,
    instanceId: IDENTITY.instanceId,
    rootStreamId: ROOT,
    worktree: CWD,
    pid: 34379,
    updatedAt: "2026-07-28T09:43:29.959Z",
    ...overrides,
  }
}

function agent(overrides: Partial<ManagedAgent> = {}): ManagedAgent {
  return {
    id: "claude-adopted",
    name: "slopenv",
    runtime: "claude",
    status: "online",
    worktree: CWD,
    scratchpadUrl: `https://app.threa.io/w/ws_one/s/${ROOT}`,
    instanceId: IDENTITY.instanceId,
    runtimeSessionId: RUNTIME,
    command: ["threa-harnessd", "adopt", RUNTIME],
    createdAt: "2026-07-28T09:00:00.000Z",
    updatedAt: "2026-07-28T09:00:00.000Z",
    ...overrides,
  }
}

/** A filesystem where the cwd holds one dead session's transcript and no live process. */
function disk(overrides: Partial<ClaudeDiskDeps> = {}): ClaudeDiskDeps {
  return {
    home: "/home/me",
    canonical: (path) => path,
    exists: (path) => path.endsWith(`${NATIVE}.jsonl`),
    read: () => "{}",
    processStart: () => undefined,
    alive: () => false,
    list: (path) => (path.endsWith("projects/-Users-me-dev-slopenv") ? [`${NATIVE}.jsonl`] : []),
    modified: () => 1_000,
    ...overrides,
  }
}

interface Recorded {
  persisted: ManagedAgent[]
  launches: unknown[]
  killed: string[]
  preflights: unknown[]
  warnings: string[]
}

function deps(overrides: Partial<AdoptDeps> = {}): AdoptDeps & Recorded {
  const recorded: Recorded = { persisted: [], launches: [], killed: [], preflights: [], warnings: [] }
  return {
    ...recorded,
    claudeConfig: () => ({ baseUrl: "https://app.threa.io", workspaceId: "ws_one", apiKey: "key" }),
    inventory: () => [],
    panes: () => [],
    links: () => [link()],
    identities: () => [],
    disk: disk(),
    isDirectory: () => true,
    scratchpadStatus: async () => "active",
    preflight: async (params) => {
      recorded.preflights.push(params)
      return { status: "linked", rootStreamId: ROOT }
    },
    launch: async (params) => {
      recorded.launches.push(params)
      return {
        tmuxSession: "1",
        tmuxWindow: "slopenv",
        tmuxWindowId: "@300",
        tmuxPaneId: "%301",
        output: "resumed",
      }
    },
    persist: (record) => void recorded.persisted.push(record),
    killWindow: (windowId) => void recorded.killed.push(windowId),
    newId: () => "claude-new",
    warn: (message) => void recorded.warnings.push(message),
    ...overrides,
  }
}

function options(overrides: Partial<AdoptOptions> = {}): AdoptOptions {
  return { runtimeSessionId: RUNTIME, rootStreamId: ROOT, ...overrides }
}

describe("adoptClaudeSession live pane", () => {
  test("records an unmanaged live pane without relaunching it", async () => {
    const dependencies = deps({ panes: () => [pane()] })
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome).toEqual({
      status: "adopted live",
      detail: "1:claude-slopenv (%211, pid 34341), bypass enabled (live launch)",
    })
    expect(dependencies.launches).toEqual([])
    expect(dependencies.persisted).toEqual([
      {
        id: "claude-new",
        name: "slopenv",
        runtime: "claude",
        status: "online",
        worktree: CWD,
        branch: undefined,
        tmuxSession: "1",
        tmuxWindow: "claude-slopenv",
        tmuxWindowId: "@204",
        tmuxPaneId: "%211",
        scratchpadUrl: `https://app.threa.io/w/ws_one/s/${ROOT}`,
        instanceId: IDENTITY.instanceId,
        runtimeSessionId: RUNTIME,
        command: ["threa-harnessd", "adopt", RUNTIME, "--root-stream-id", ROOT, "--cwd", CWD, "--name", "slopenv"],
        createdAt: dependencies.persisted[0]!.createdAt,
        updatedAt: dependencies.persisted[0]!.updatedAt,
      },
    ])
  })

  test("adopts a session whose id the cwd no longer derives, on the link record's word", async () => {
    // The shape a hostname change leaves behind: the runtime keeps the id it
    // was born with, so `${host}:${cwd}` stops reproducing it. The pane carries
    // no THREA_* env either, so only the link record still binds the two.
    const drifted = "ccs-ac050fb309510f5c"
    const dependencies = deps({
      panes: () => [
        pane({
          startCommand:
            "/usr/bin/claude --name threa.leftie --dangerously-load-development-channels server:threa-channel --dangerously-skip-permissions",
        }),
      ],
      links: () => [link({ runtimeSessionId: drifted, instanceId: "cc-ac050fb309510f5c" })],
    })
    const outcome = await adoptClaudeSessionUnlocked(options({ runtimeSessionId: drifted }), dependencies)

    expect(outcome.status).toBe("adopted live")
    expect(dependencies.persisted[0]).toMatchObject({
      runtimeSessionId: drifted,
      instanceId: "cc-ac050fb309510f5c",
      worktree: CWD,
    })
  })
})

describe("adoptClaudeSession cold takeover", () => {
  test("resumes the recovered transcript in a new window and records it", async () => {
    const dependencies = deps()
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome).toEqual({
      status: "taken over",
      detail: `1:slopenv resuming ${NATIVE}, bypass disabled (default)`,
    })
    expect(dependencies.launches).toEqual([
      {
        name: "slopenv",
        cwd: CWD,
        tmux: undefined,
        resumeSessionId: NATIVE,
        rootStreamId: ROOT,
        identity: IDENTITY,
        noYolo: true,
      },
    ])
    expect(dependencies.persisted.at(-1)).toMatchObject({
      status: "online",
      tmuxWindowId: "@300",
      tmuxPaneId: "%301",
      worktree: CWD,
      runtimeSessionId: RUNTIME,
      instanceId: IDENTITY.instanceId,
    })
  })

  // The wait/error cold-start semantics live in `preflightRuntimeSession` and
  // in the launch command, not in these params — see the launch-command test.
  test("preflights the exact root with the adopted identity and cwd", async () => {
    const dependencies = deps()
    await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(dependencies.preflights).toMatchObject([
      {
        baseUrl: "https://app.threa.io",
        workspaceId: "ws_one",
        apiKey: "key",
        runtimeKind: "claude-code-channel",
        instanceId: IDENTITY.instanceId,
        runtimeSessionId: RUNTIME,
        localCwd: CWD,
        expectedRootStreamId: ROOT,
        labelName: "coding",
      },
    ])
    // The display name follows THREA_DISPLAY_NAME / config, which the ambient
    // environment sets; only the worktree suffix is this code's contribution.
    expect((dependencies.preflights[0] as { displayName: string }).displayName).toEndWith(" - slopenv")
  })

  test("kills the window and records error when the scratchpad is archived mid-takeover", async () => {
    let probes = 0
    const dependencies = deps({ scratchpadStatus: async () => (++probes === 1 ? "active" : "archived") })
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome.status).toBe("refused archived")
    expect(dependencies.killed).toEqual(["@300"])
    expect(dependencies.persisted.at(-1)).toMatchObject({ status: "error" })
  })
})

describe("adoptClaudeSession permission mode", () => {
  test("a takeover that cannot observe the original permission mode announces the downgrade", async () => {
    const dependencies = deps()
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(dependencies.launches).toMatchObject([{ noYolo: true }])
    expect(dependencies.warnings).toHaveLength(1)
    expect(dependencies.warnings[0]).toContain("--yolo")
    expect(outcome.detail).toContain("bypass disabled (default)")
  })
})

describe("adoptClaudeSession refusals", () => {
  test("refuses a runtime session nothing on this machine binds to the cwd", async () => {
    const outcome = await adoptClaudeSessionUnlocked(
      options({ runtimeSessionId: "ccs-someone-else", cwd: CWD }),
      deps({ links: () => [] })
    )

    expect(outcome.status).toBe("refused identity mismatch")
    expect(outcome.detail).toContain(`derives ${RUNTIME}`)
  })

  test("refuses when the pane in the cwd is running a different runtime session", async () => {
    const stranger = pane({
      startCommand: COMMAND.replace(RUNTIME, "ccs-stranger"),
    })
    const outcome = await adoptClaudeSessionUnlocked(
      options(),
      deps({ panes: () => [stranger], links: () => [link()] })
    )

    expect(outcome.status).toBe("refused identity mismatch")
    expect(outcome.detail).toContain("ccs-stranger")
  })

  test("refuses when the attesting sources disagree about the instance id", async () => {
    const outcome = await adoptClaudeSessionUnlocked(
      options(),
      deps({ links: () => [link({ instanceId: "cc-elsewhere" })], inventory: () => [agent()] })
    )

    expect(outcome.status).toBe("refused identity mismatch")
    expect(outcome.detail).toContain("instance id disagreement")
  })

  test("refuses to take over while a paneless Claude still runs in the cwd", async () => {
    const live = disk({
      list: (path) => (path.endsWith("sessions") ? ["34341.json"] : [`${NATIVE}.jsonl`]),
      read: () =>
        JSON.stringify({ pid: 34341, sessionId: NATIVE, cwd: CWD, procStart: START, name: "slopenv", status: "idle" }),
      processStart: () => START,
      alive: () => true,
    })
    const dependencies = deps({ disk: live })
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome.status).toBe("refused live without pane")
    expect(outcome.detail).toContain("34341")
    expect(dependencies.launches).toEqual([])

    // --force waives the refusal to launch, NOT the rule that two Claudes never
    // share one conversation: the survivor holds the only transcript here.
    const forced = deps({ disk: live })
    const forcedOutcome = await adoptClaudeSessionUnlocked(options({ force: true }), forced)
    expect(forcedOutcome.status).toBe("refused missing transcript")
    expect(forced.launches).toEqual([])

    // With an unheld transcript to fall back to, --force takes over that one.
    const OTHER = "123e4567-e89b-42d3-a456-426614174000"
    const spare = deps({
      disk: disk({
        list: (path) => (path.endsWith("sessions") ? ["34341.json"] : [`${NATIVE}.jsonl`, `${OTHER}.jsonl`]),
        read: () =>
          JSON.stringify({
            pid: 34341,
            sessionId: NATIVE,
            cwd: CWD,
            procStart: START,
            name: "slopenv",
            status: "idle",
          }),
        processStart: () => START,
        alive: () => true,
        modified: (path) => (path.includes(NATIVE) ? 9_000 : 2_000),
      }),
    })
    expect((await adoptClaudeSessionUnlocked(options({ force: true }), spare)).status).toBe("taken over")
    expect(spare.launches).toMatchObject([{ resumeSessionId: OTHER }])
  })

  test("refuses an archived scratchpad before writing or launching anything", async () => {
    const dependencies = deps({ scratchpadStatus: async () => "archived" })
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome).toEqual({ status: "refused archived", detail: ROOT })
    expect(dependencies.preflights).toEqual([])
    expect(dependencies.persisted).toEqual([])
    expect(dependencies.launches).toEqual([])
  })

  test("never launches when the preflight links a different root", async () => {
    const dependencies = deps({
      preflight: async () => ({ status: "mismatch", rootStreamId: "stream_replacement", expectedRootStreamId: ROOT }),
    })
    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome.status).toBe("refused identity mismatch")
    expect(outcome.detail).toContain("stream_replacement")
    expect(dependencies.launches).toEqual([])
    expect(dependencies.persisted).toEqual([])
  })
})

describe("boot dialogs", () => {
  test("adoption records the session online only after the launch settles them", async () => {
    const order: string[] = []
    const dependencies = deps({
      launch: async () => {
        order.push("boot")
        return {
          tmuxSession: "1",
          tmuxWindow: "slopenv",
          tmuxWindowId: "@300",
          tmuxPaneId: "%301",
          output: "❯ ",
        }
      },
      persist: (record) => void order.push(`persist:${record.status}`),
    })
    await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(order).toEqual(["boot", "persist:online"])
  })
})

describe("takeover launch command", () => {
  test("is the managed shape reconnect can parse, resuming the recovered conversation", () => {
    const command = claudeLaunchCommand(
      claudeLaunchArgs({
        claudeBin: "/opt/claude",
        name: "slopenv",
        channel: "threa-channel",
        mcpConfig: "/tmp/threa.json",
        resumeSessionId: NATIVE,
      }),
      IDENTITY,
      {},
      "wait",
      "error",
      ROOT
    )

    // The original hand-started launch (`--name slopenv`) is NOT parseable by
    // the strict parser, which is why `reconnect` could never touch it. A taken
    // over session is, so it stays reconnectable from then on.
    expect(parseClaudeLaunch(command)).toMatchObject({
      executable: "/opt/claude",
      name: "threa.slopenv",
      resumeSessionId: NATIVE,
      channel: "threa-channel",
      mcpConfig: "/tmp/threa.json",
      skipPermissions: true,
    })
    expect(command).toContain("THREA_COLD_START_IF_ARCHIVED=wait")
    expect(command).toContain("THREA_COLD_START_IF_MISSING=error")
    expect(command).toContain(`THREA_EXPECTED_ROOT_STREAM_ID=${ROOT}`)
    expect(parseClaudeLaunch(COMMAND)).toBeUndefined()
  })
})

describe("claude disk discovery", () => {
  test("takes the newest transcript and honours an explicit pin", () => {
    const files = disk({
      list: () => [`${NATIVE}.jsonl`, "123e4567-e89b-42d3-a456-426614174000.jsonl", "notes.txt"],
      modified: (path) => (path.includes(NATIVE) ? 2_000 : 9_000),
      exists: () => true,
    })

    expect(resolveClaudeTranscript(CWD, undefined, files).sessionId).toBe("123e4567-e89b-42d3-a456-426614174000")
    expect(resolveClaudeTranscript(CWD, NATIVE, files).sessionId).toBe(NATIVE)
    expect(() => resolveClaudeTranscript(CWD, "not-a-uuid", files)).toThrow("not a Claude session UUID")
  })
})

describe("adoptClaudeSession opposing evidence", () => {
  test("a directory the identity store binds to another session is refused", async () => {
    // Filtering identity records to the requested id before looking made the
    // opposing one invisible, and the link record was then enough: the takeover
    // resumed the newest transcript in a directory the store says is someone
    // else's, under this scratchpad.
    const dependencies = deps({
      identities: () => [
        {
          runtimeSessionId: "ccs-someone-else",
          instanceId: "cc-someone-else",
          worktree: CWD,
          runtimeKind: "claude-code-channel",
          mintedAt: "2026-07-29T00:00:00.000Z",
          source: "mint",
        },
      ],
    })

    const outcome = await adoptClaudeSessionUnlocked(options(), dependencies)

    expect(outcome.status).toBe("refused identity mismatch")
    expect(outcome.detail).toContain("ccs-someone-else")
    expect(dependencies.launches).toEqual([])
  })
})
