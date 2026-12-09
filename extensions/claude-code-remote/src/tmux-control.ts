import { spawnSync } from "node:child_process"
import { setTimeout as sleep } from "node:timers/promises"

function paneTarget(): string | undefined {
  const explicit = process.env.THREA_TMUX_TARGET?.trim()
  if (explicit) return explicit
  const pane = process.env.TMUX_PANE?.trim()
  return pane || undefined
}

export interface TmuxPaneSnapshot {
  sessionName: string
  windowName: string
  windowId: string
  paneId: string
  panePid: number
  width: number
  height: number
  cwd: string
  branch: string | null
  view: string
}

export interface LocalCommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

export type LocalCommandRunner = (command: string[], input?: string) => LocalCommandResult

function runLocalCommand(command: string[], input?: string): LocalCommandResult {
  const [file, ...args] = command
  const result = spawnSync(file!, args, { encoding: "utf8", input })
  return {
    exitCode: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? (result.error ? result.error.message : ""),
  }
}

export function captureTmuxPaneSnapshot(run: LocalCommandRunner = runLocalCommand): TmuxPaneSnapshot {
  const target = paneTarget()
  if (!target) throw new Error("tmux pane target is unavailable")

  const details = run([
    "tmux",
    "display-message",
    "-p",
    "-t",
    target,
    "#{session_name}\t#{window_name}\t#{window_id}\t#{pane_id}\t#{pane_pid}\t#{pane_width}\t#{pane_height}\t#{pane_current_path}\t#{pane_dead}",
  ])
  if (details.exitCode !== 0) {
    throw new Error(details.stderr.trim() || `tmux could not inspect ${target}`)
  }
  const [sessionName, windowName, windowId, paneId, pidText, widthText, heightText, cwd, dead] = details.stdout
    .trimEnd()
    .split("\t")
  const panePid = Number(pidText)
  const width = Number(widthText)
  const height = Number(heightText)
  if (
    !sessionName ||
    !windowName ||
    !windowId ||
    !paneId ||
    !cwd ||
    dead !== "0" ||
    !Number.isSafeInteger(panePid) ||
    panePid <= 0 ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    !Number.isSafeInteger(height) ||
    height <= 0
  ) {
    throw new Error(`tmux returned invalid pane details for ${target}`)
  }

  const captured = capturePane(paneId, run)
  if (captured.exitCode !== 0) {
    throw new Error(captured.stderr.trim() || `tmux could not capture ${paneId}`)
  }
  const branchResult = run(["git", "-C", cwd, "branch", "--show-current"])
  return {
    sessionName,
    windowName,
    windowId,
    paneId,
    panePid,
    width,
    height,
    cwd,
    branch: branchResult.exitCode === 0 ? branchResult.stdout.trim() || null : null,
    view: captured.stdout
      .replace(/[ \t]+$/gm, "")
      .trim()
      .slice(-20_000),
  }
}

/** True only inside tmux with a known pane to drive; gates whether session control is advertised at all. */
export function tmuxAvailable(): boolean {
  return Boolean(process.env.TMUX && paneTarget())
}

function sendKeys(args: string[], run: LocalCommandRunner = runLocalCommand): boolean {
  const target = paneTarget()
  if (!target) return false
  try {
    return run(["tmux", "send-keys", "-t", target, ...args]).exitCode === 0
  } catch {
    return false
  }
}

/** Interrupt the current Claude Code turn (single Esc). Harmless at an idle prompt. */
export function interrupt(): boolean {
  return sendKeys(["Escape"])
}

/**
 * Clears the input line, types the text verbatim, then presses Enter after a settle that lets slash-command
 * autocomplete resolve.
 */
export async function submitLine(
  text: string,
  opts: { settleMs?: number; run?: LocalCommandRunner } = {}
): Promise<boolean> {
  const settleMs = opts.settleMs ?? 150
  const run = opts.run ?? runLocalCommand
  if (!sendKeys(["C-u"], run)) return false
  if (!sendKeys(["-l", text], run)) return false
  if (settleMs > 0) await sleep(settleMs)
  return sendKeys(["Enter"], run)
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const MODEL_SWITCH_DIALOG_RE = /^\s*❯\s*1\.\s*Yes, switch/m
const MODEL_CONFIRM_POLLS = 8
const MODEL_CONFIRM_POLL_MS = 250

export interface ModelChangeResult {
  ok: boolean
  confirmed: boolean
  unknownAlias?: boolean
}

/** Submit `/model <alias>` and confirm the switch dialog if it appears within the poll window; nothing is pressed blind. */
export async function submitModelChange(
  alias: string,
  opts: { settleMs?: number; pollMs?: number; run?: LocalCommandRunner } = {}
): Promise<ModelChangeResult> {
  const run = opts.run ?? runLocalCommand
  if (!(await submitLine(`/model ${alias}`, opts))) return { ok: false, confirmed: false }
  const target = paneTarget()
  if (!target) return { ok: false, confirmed: false }
  const pollMs = opts.pollMs ?? MODEL_CONFIRM_POLL_MS
  const notFound = new RegExp(`Model '${escapeRegExp(alias)}' not found`)
  for (let i = 0; i < MODEL_CONFIRM_POLLS; i++) {
    if (pollMs > 0) await sleep(pollMs)
    const captured = capturePane(target, run)
    if (captured.exitCode !== 0) break
    if (notFound.test(captured.stdout)) return { ok: false, confirmed: false, unknownAlias: true }
    if (MODEL_SWITCH_DIALOG_RE.test(captured.stdout)) {
      return { ok: sendKeys(["Enter"], run), confirmed: true }
    }
  }
  return { ok: true, confirmed: false }
}

const IDLE_PROMPT_RE = /^❯\s*$/m
const BOOT_DIALOG_RE = /^\s*(Press )?Enter to (confirm|continue)/m
const MENU_PROMPT_RE = /^\s*❯\s*\d+\./m

/**
 * A modal (permission prompt, AskUserQuestion, boot dialog) hides the
 * composer, so an empty composer line proves none is up and wins first.
 */
export function claudePaneShowsModal(text: string): boolean {
  if (IDLE_PROMPT_RE.test(text)) return false
  return BOOT_DIALOG_RE.test(text) || MENU_PROMPT_RE.test(text)
}

function capturePane(target: string, run: LocalCommandRunner) {
  return run(["tmux", "capture-pane", "-p", "-t", target])
}

function readPane(target: string, run: LocalCommandRunner): string | undefined {
  try {
    const captured = capturePane(target, run)
    return captured.exitCode === 0 ? captured.stdout : undefined
  } catch {
    return undefined
  }
}

function composerShowsPaste(screen: string, text: string): boolean {
  const composer = screen
    .split("\n")
    .map((line) => line.trimStart())
    .findLast((line) => line.startsWith("❯"))
  if (composer === undefined) return false
  const head = text.trimStart().split("\n")[0]!.slice(0, 20)
  return new RegExp(`^❯\\s*(${escapeRegExp(head)}|\\[Pasted text)`).test(composer)
}

/**
 * Fold text into the running turn without interrupting it, pasted as one block so newlines don't submit and a
 * leading `/` can't open the slash menu. Returns false without typing when the pane shows a modal or cannot be
 * read, and before Enter when the composer lacks the paste or `refused` returns true; a refusal then clears the
 * composer unless a modal is showing.
 */
export async function steerText(
  text: string,
  opts: { settleMs?: number; run?: LocalCommandRunner; refused?: () => boolean } = {}
): Promise<boolean> {
  const target = paneTarget()
  if (!target) return false
  const run = opts.run ?? runLocalCommand
  const settleMs = opts.settleMs ?? 150
  const before = readPane(target, run)
  if (before === undefined || claudePaneShowsModal(before)) return false
  if (!sendKeys(["C-u"], run)) return false
  if (!pasteText(target, text, run)) return false
  if (settleMs > 0) await sleep(settleMs)
  const after = readPane(target, run)
  if (after === undefined) return false
  if (composerShowsPaste(after, text) && !opts.refused?.()) return sendKeys(["Enter"], run)
  if (!claudePaneShowsModal(after)) sendKeys(["C-u"], run)
  return false
}

function pasteText(target: string, text: string, run: LocalCommandRunner): boolean {
  try {
    if (run(["tmux", "load-buffer", "-b", "threa-steer", "-"], text).exitCode !== 0) return false
    return run(["tmux", "paste-buffer", "-d", "-p", "-b", "threa-steer", "-t", target]).exitCode === 0
  } catch {
    return false
  }
}
