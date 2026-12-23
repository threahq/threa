import { describe, expect, test } from "bun:test"
import { acceptClaudeBootPrompts, blockedPromptSummary, classifyClaudePane } from "./claude-boot"

const RESUME_PROMPT = [
  "  This session is 2h 48m old and 274.9k tokens.",
  "  Resuming the full session will consume a substantial portion of your usage",
  "  limits. We recommend resuming from a summary.",
  "❯ 1. Resume from summary (recommended)",
  "  2. Resume full session as-is",
  "  3. Don't ask me again",
].join("\n")

const UNKNOWN_MENU = ["Something new needs a decision", "❯ 1. Do the thing", "  2. Do the other thing"].join("\n")

const FOOTER = " enter to confirm · esc to cancel"
const trustPrompt = (cursor: "no" | "yes") =>
  [
    " Trust this folder?",
    " /tmp/project",
    " Files here can run code without asking. Learn more",
    cursor === "no" ? " ❯ No, exit" : "   No, exit",
    cursor === "yes" ? " ❯ Yes, I trust this folder" : "   Yes, I trust this folder",
    FOOTER,
  ].join("\n")
const CHANNELS_PROMPT = [
  "  WARNING: Loading development channels",
  "  Channels: server:threa-channel",
  "  ❯ 1. I am using this for local development",
  "    2. Exit",
  ` ${FOOTER}`,
].join("\n")
const BYPASS_PROMPT = [
  "  WARNING: Claude Code running in Bypass Permissions mode",
  "  ❯ No, exit",
  "    Yes, I accept",
  ` ${FOOTER}`,
].join("\n")

const MODEL_SWITCH_PROMPT = [
  "Switch model?",
  "Your next response will be slower and use more tokens",
  "This conversation is cached for the current model. Switching to Opus 5 means the full history gets re-read on your next message.",
  "❯ 1. Yes, switch to Opus 5",
  "  2. No, go back",
  "",
  FOOTER,
].join("\n")

describe("classifyClaudePane", () => {
  test("recognizes each interstitial family", () => {
    expect(classifyClaudePane(RESUME_PROMPT)).toBe("resume-prompt")
    expect(classifyClaudePane(trustPrompt("no"))).toBe("safe-dialog")
    expect(classifyClaudePane(CHANNELS_PROMPT)).toBe("safe-dialog")
    expect(classifyClaudePane("Update installed\nPress Enter to continue")).toBe("safe-dialog")
    expect(classifyClaudePane(BYPASS_PROMPT)).toBe("menu")
    expect(classifyClaudePane(`❯ Yes, I trust this folder\n\n${BYPASS_PROMPT}`)).toBe("menu")
    expect(classifyClaudePane(BYPASS_PROMPT.replace("esc to cancel", "esc to reject"))).toBe("menu")
    expect(classifyClaudePane(MODEL_SWITCH_PROMPT)).toBe("safe-dialog")
    expect(classifyClaudePane(UNKNOWN_MENU)).toBe("menu")
    expect(classifyClaudePane("some output\n❯ \n")).toBe("idle")
    expect(classifyClaudePane("✻ Brewing…\n❯ queued message\nesc to interrupt")).toBe("working")
  })

  test("should classify as working, not a dialog, when transcript prose quotes Enter to confirm or Switch model?", () => {
    const prose = [
      "⏺ The trust prompt ends with Press Enter to confirm, and Enter to continue on update notices.",
      '⏺ The fixture quotes "Switch model?" with "❯ 1. Yes, switch to Opus 5" and "❯ 1. Resume from summary".',
      "✻ Brewing…",
      "esc to interrupt",
    ].join("\n")
    expect(classifyClaudePane(prose)).toBe("working")
  })
})

describe("acceptClaudeBootPrompts", () => {
  test("answers the resume-from-summary interstitial and settles idle", async () => {
    const screens = [RESUME_PROMPT, "\n❯ \n"]
    const keys: string[][] = []
    let frame = 0
    const outcome = await acceptClaudeBootPrompts("%1", {
      capture: () => screens[Math.min(frame++, screens.length - 1)]!,
      keys: (_pane, sent) => void keys.push(sent),
      sleep: async () => undefined,
    })
    expect(keys).toEqual([["Enter"]])
    expect(outcome).toMatchObject({ settled: true, state: "idle" })
  })

  test("should move off the preselected exit option before confirming trust, then accept the channels prompt", async () => {
    const screens = [trustPrompt("no"), trustPrompt("yes"), CHANNELS_PROMPT, "\n❯ \n"]
    const keys: string[][] = []
    const outcome = await acceptClaudeBootPrompts("%1", {
      capture: () => screens.shift()!,
      keys: (_pane, sent) => void keys.push(sent),
      sleep: async () => undefined,
    })
    expect(keys).toEqual([["Down"], ["Enter"], ["Enter"]])
    expect(outcome).toMatchObject({ settled: true, state: "idle" })
  })

  test("should confirm a model switch with or without a footer", async () => {
    for (const prompt of [MODEL_SWITCH_PROMPT, MODEL_SWITCH_PROMPT.replace(FOOTER, "")]) {
      const screens = [prompt, "\n❯ \n"]
      const keys: string[][] = []
      await acceptClaudeBootPrompts("%1", {
        capture: () => screens.shift()!,
        keys: (_pane, sent) => void keys.push(sent),
        sleep: async () => undefined,
      })
      expect(keys).toEqual([["Enter"]])
    }
  })

  test("should leave a dialog with no known accepting option unanswered", async () => {
    const keys: string[][] = []
    const outcome = await acceptClaudeBootPrompts("%1", {
      capture: () => BYPASS_PROMPT,
      keys: (_pane, sent) => void keys.push(sent),
      sleep: async () => undefined,
    })
    expect(keys).toEqual([])
    expect(outcome.state).toBe("blocked")
    expect(blockedPromptSummary(outcome.lastCapture)).toBe("❯ No, exit")
  })

  test("should stop waiting once the pane is gone, keeping its last output", async () => {
    const screens = ["error: bad config\n", ""]
    const outcome = await acceptClaudeBootPrompts("%1", {
      capture: () => screens.shift()!,
      keys: () => undefined,
      sleep: async () => undefined,
    })
    expect(outcome).toEqual({ settled: false, state: "exited", lastCapture: "error: bad config\n" })
  })

  test("reports a persistent unrecognized menu as blocked without pressing anything", async () => {
    const keys: string[][] = []
    const outcome = await acceptClaudeBootPrompts("%1", {
      capture: () => UNKNOWN_MENU,
      keys: (_pane, sent) => void keys.push(sent),
      sleep: async () => undefined,
    })
    expect(keys).toEqual([])
    expect(outcome).toMatchObject({ settled: false, state: "blocked" })
    expect(blockedPromptSummary(outcome.lastCapture)).toBe("❯ 1. Do the thing")
  })
})
