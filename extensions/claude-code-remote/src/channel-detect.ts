import { execFileSync } from "node:child_process"

const DEV_CHANNELS_FLAG = "--dangerously-load-development-channels"

/**
 * Whether the parent command line loaded this server as a dev channel; the launch flag is the only signal, as
 * Claude Code negotiates identical MCP capabilities either way (verified against 2.1.206).
 */
export function isChannelLaunch(parentCommand: string, serverKey: string): boolean {
  const tokens = parentCommand.split(/\s+/)
  const target = `server:${serverKey}`
  return tokens.some((token, i) => {
    if (token === DEV_CHANNELS_FLAG) return (tokens[i + 1] ?? "").split(",").includes(target)
    if (token.startsWith(`${DEV_CHANNELS_FLAG}=`)) {
      return token
        .slice(DEV_CHANNELS_FLAG.length + 1)
        .split(",")
        .includes(target)
    }
    return false
  })
}

/**
 * Whether Claude was launched with `--settings <settingsPath>` — the file that declares
 * the stop hooks. It cannot tell whether Claude honours them (`disableAllHooks` wins).
 * `ps` prints arguments space-joined, so a path containing spaces is matched whole.
 */
export function launchedWithSettings(parentCommand: string, settingsPath: string): boolean {
  return ` ${parentCommand} `.includes(` --settings ${settingsPath} `)
}

export type ChannelActivation = { active: true } | { active: false; reason: "no-server-key" | "flag-missing" }

/**
 * Activates only when the registration's own key (THREA_CHANNEL_SERVER_KEY) matches the launch flag; without a
 * key the instance serves plain MCP, since several registrations of this script can share one session.
 */
export function channelActivation(parentCommand: string, serverKey: string | undefined): ChannelActivation {
  if (!serverKey) return { active: false, reason: "no-server-key" }
  return isChannelLaunch(parentCommand, serverKey) ? { active: true } : { active: false, reason: "flag-missing" }
}

/** The full command line of a process, or "" when unreadable (dead pid, no ps). */
export function readParentCommand(pid: number): string {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim()
  } catch {
    return ""
  }
}
