import { describe, expect, test } from "bun:test"
import { channelActivation, isChannelLaunch, launchedWithSettings, readParentCommand } from "./channel-detect"

// Real launch shapes captured from running sessions (spawn.sh and harnessd).
const SPAWN_SH_CMD =
  "/Users/kris/.local/bin/claude --name threa.channel-gate-scratchpad --dangerously-load-development-channels server:threa --dangerously-skip-permissions"
const HARNESSD_CMD =
  "/Users/kris/.local/bin/claude --name threa.background-uploads --mcp-config /Users/kris/.threa/harnessd/mcp/background-uploads.json --dangerously-load-development-channels server:threa --dangerously-skip-permissions"

describe("isChannelLaunch", () => {
  test("recognizes both real spawn paths", () => {
    expect(isChannelLaunch(SPAWN_SH_CMD, "threa")).toBe(true)
    expect(isChannelLaunch(HARNESSD_CMD, "threa")).toBe(true)
  })

  test("rejects a plain claude launch", () => {
    expect(isChannelLaunch("/Users/kris/.local/bin/claude --dangerously-skip-permissions", "threa")).toBe(false)
    expect(isChannelLaunch("", "threa")).toBe(false)
  })

  test("requires an exact server name, not a prefix", () => {
    expect(isChannelLaunch("claude --dangerously-load-development-channels server:threa2", "threa")).toBe(false)
  })
})

describe("channelActivation", () => {
  const CHANNEL_CMD =
    "claude --dangerously-load-development-channels server:threa-channel --dangerously-skip-permissions"

  test("activates when the registration key is named in the launch flag", () => {
    expect(channelActivation(CHANNEL_CMD, "threa-channel")).toEqual({ active: true })
  })

  test("stays plain without a registration-carried key, even under the channel flag", () => {
    // The Jul 2026 twin regression: a stale duplicate registration of this same
    // script passes any constant-based check because its argv is identical.
    // Without its own key it must never link.
    expect(channelActivation(CHANNEL_CMD, undefined)).toEqual({ active: false, reason: "no-server-key" })
  })
})

describe("launchedWithSettings", () => {
  test("matches only the exact settings path passed to --settings", () => {
    const command =
      "claude --mcp-config /m/s.json --settings /m/s.settings.json --dangerously-load-development-channels server:c"
    expect([
      launchedWithSettings(command, "/m/s.settings.json"),
      launchedWithSettings(command, "/m/other.settings.json"),
      launchedWithSettings("claude --mcp-config /m/s.json", "/m/s.settings.json"),
      launchedWithSettings("claude --settings /home/a b/s.settings.json --verbose", "/home/a b/s.settings.json"),
      launchedWithSettings(command, "/m/s.settings"),
    ]).toEqual([true, false, false, true, false])
  })
})
