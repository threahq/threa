import { capturePane, sendKeys } from "./tmux"

const BOOT_DIALOG_RE = /^\s*(?:(?:Press )?Enter to (?:confirm|continue)|enter to confirm · esc to \w+\s*$)/m
const ACCEPTED_OPTION_RE =
  /^\s*(?:❯\s*)?(?:\d+\.\s*)?(?:Yes, I trust this folder|I am using this for local development|Yes, switch to .+)\s*$/
const MODEL_SWITCH_DIALOG_RE = /^\s*❯\s*1\.\s*Yes, switch/m
const IDLE_PROMPT_RE = /^❯\s*$/m
const RESUME_PROMPT_RE = /^\s*❯\s*\d+\.\s*Resume from summary/m
const MENU_PROMPT_RE = /^\s*❯\s*\d+\./m

export type ClaudePaneState = "idle" | "safe-dialog" | "resume-prompt" | "menu" | "working"

export function classifyClaudePane(text: string): ClaudePaneState {
  if (IDLE_PROMPT_RE.test(text)) return "idle"
  if (RESUME_PROMPT_RE.test(text)) return "resume-prompt"
  if (MODEL_SWITCH_DIALOG_RE.test(text)) return "safe-dialog"
  if (BOOT_DIALOG_RE.test(text)) {
    const menu = lastMenu(text)
    return !menu || menu.lines.some((line) => ACCEPTED_OPTION_RE.test(line)) ? "safe-dialog" : "menu"
  }
  if (MENU_PROMPT_RE.test(text)) return "menu"
  return "working"
}

function lastMenu(text: string): { cursor: string; lines: string[] } | undefined {
  const lines = text.split("\n")
  const at = lines.findLastIndex((line) => /^\s*❯\s*\S/.test(line))
  if (at === -1) return undefined
  const isBlank = (line: string) => line.trim() === ""
  const end = lines.findIndex((line, index) => index > at && isBlank(line))
  return {
    cursor: lines[at]!,
    lines: lines.slice(lines.slice(0, at).findLastIndex(isBlank) + 1, end === -1 ? undefined : end),
  }
}

export function blockedPromptSummary(text: string): string {
  return lastMenu(text)?.cursor.trim() ?? "unrecognized interactive prompt"
}

function keyTowardAcceptedOption(text: string): "Enter" | "Down" {
  const menu = lastMenu(text)
  return !menu || ACCEPTED_OPTION_RE.test(menu.cursor) ? "Enter" : "Down"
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
  state: "idle" | "blocked" | "exited" | "timeout"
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
    const captured = deps.capture(paneId)
    const paneIsGone = captured === ""
    if (paneIsGone) {
      console.warn("harnessd: Claude Code exited while it was starting")
      return { settled: false, state: "exited", lastCapture: text }
    }
    text = captured
    const state = classifyClaudePane(text)
    if (state === "resume-prompt" || state === "safe-dialog") {
      menuStreak = 0
      const key = state === "safe-dialog" ? keyTowardAcceptedOption(text) : "Enter"
      deps.keys(paneId, [key])
      await deps.sleep(key === "Enter" ? 1000 : 250)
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
