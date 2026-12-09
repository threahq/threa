import { spawnSync } from "node:child_process"

function paneTarget(): string | undefined {
  return process.env.THREA_TMUX_TARGET?.trim() || process.env.TMUX_PANE?.trim() || undefined
}

/** Kills this process's own tmux window, and the runtime with it, so do any last writes first. */
export function killOwnWindow(): boolean {
  const target = paneTarget()
  if (!target) return false
  try {
    return spawnSync("tmux", ["kill-window", "-t", target], { encoding: "utf8" }).status === 0
  } catch {
    return false
  }
}
