import { capturePane, sendKeys } from "./tmux"

const BOOT_DIALOG_RE = /^\s*(Press )?Enter to (confirm|continue)/m
const MODEL_SWITCH_DIALOG_RE = /^\s*❯\s*1\.\s*Yes, switch/m
const IDLE_PROMPT_RE = /^❯\s*$/m
const RESUME_PROMPT_RE = /^\s*❯\s*\d+\.\s*Resume from summary/m
const MENU_PROMPT_RE = /^\s*❯\s*\d+\./m

export type ClaudePaneState = "idle" | "safe-dialog" | "resume-prompt" | "menu" | "working"

export function classifyClaudePane(text: string): ClaudePaneState {
  if (IDLE_PROMPT_RE.test(text)) return "idle"
  if (RESUME_PROMPT_RE.test(text)) return "resume-prompt"
  if (BOOT_DIALOG_RE.test(text)) return "safe-dialog"
  if (MODEL_SWITCH_DIALOG_RE.test(text)) return "safe-dialog"
  if (MENU_PROMPT_RE.test(text)) return "menu"
  return "working"
}

export function blockedPromptSummary(text: string): string {
  return text.match(/^\s*(❯\s*\d+\..*)$/m)?.[1]?.trim() ?? "unrecognized interactive prompt"
}

export interface ClaudeBootDeps {
  capture: (paneId: string) => string
  keys: (paneId: string, keys: string[]) => void
  sleep: (ms: number) => Promise<void>
}

export function defaultClaudeBootDeps(): ClaudeBootDeps {
  return { capture: capturePane, keys: sendKeys, sleep: Bun.sleep }
}

export interface ClaudeBootOutcome {
  settled: boolean
  state: "idle" | "blocked" | "timeout"
  lastCapture: string
}

export function warnIfBlocked(outcome: ClaudeBootOutcome): ClaudeBootOutcome {
  if (outcome.state === "blocked") {
    console.warn(
      `harnessd: Claude pane is blocked at an interactive prompt: ${blockedPromptSummary(outcome.lastCapture)}`
    )
  }
  return outcome
}

export async function acceptClaudeBootPrompts(
  paneId: string,
  deps: ClaudeBootDeps = defaultClaudeBootDeps(),
  opts?: { waitMs?: number }
): Promise<ClaudeBootOutcome> {
  const deadline = Date.now() + (opts?.waitMs ?? Number(process.env.THREA_HARNESSD_CLAUDE_BOOT_WAIT_MS ?? 45_000))
  let menuStreak = 0
  let text = ""
  while (Date.now() < deadline) {
    text = deps.capture(paneId)
    const state = classifyClaudePane(text)
    if (state === "resume-prompt" || state === "safe-dialog") {
      menuStreak = 0
      deps.keys(paneId, ["Enter"])
      await deps.sleep(1000)
      continue
    }
    if (state === "idle") return { settled: true, state: "idle", lastCapture: text }
    if (state === "menu") {
      if (++menuStreak >= 3) return { settled: false, state: "blocked", lastCapture: text }
    } else {
      menuStreak = 0
    }
    await deps.sleep(500)
  }
  console.warn("harnessd: Claude Code boot did not settle before the wait deadline; continuing")
  return { settled: false, state: "timeout", lastCapture: text }
}
