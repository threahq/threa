import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"

export interface ArchiveCleanupReport {
  committed: boolean
  pushed: boolean
  removed: boolean
  reason?: string
}

export const PRESERVE_RUNGS = ["none", "commit", "commit+push"] as const
export type PreserveRung = (typeof PRESERVE_RUNGS)[number]

export interface WindDownPolicy {
  preserve: PreserveRung
  reclaim: boolean
}

export const DEFAULT_WIND_DOWN_POLICY: WindDownPolicy = { preserve: "commit+push", reclaim: true }

function rung(preserve: PreserveRung): number {
  return PRESERVE_RUNGS.indexOf(preserve)
}

const PROTECTED_BRANCHES = new Set(["main", "master", "HEAD"])
const GIT_TIMEOUT_MS = 30_000
const COMMIT_TIMEOUT_MS = 120_000
const PUSH_TIMEOUT_MS = 120_000
const REMOVE_TIMEOUT_MS = 120_000

function git(cwd: string, args: string[], timeoutMs = GIT_TIMEOUT_MS): { ok: boolean; stdout: string } {
  try {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", timeout: timeoutMs })
    return { ok: result.status === 0, stdout: (result.stdout ?? "").trim() }
  } catch {
    return { ok: false, stdout: "" }
  }
}

export function pushBranchAndRemoveWorktree(
  cwd: string,
  log: (message: string) => void,
  policy: WindDownPolicy = DEFAULT_WIND_DOWN_POLICY
): ArchiveCleanupReport {
  const report: ArchiveCleanupReport = { committed: false, pushed: false, removed: false }

  if (!git(cwd, ["rev-parse", "--is-inside-work-tree"]).ok) {
    report.reason = "not a git worktree"
    return report
  }
  const branch = git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout
  if (!branch || PROTECTED_BRANCHES.has(branch)) {
    report.reason = `branch '${branch || "?"}' is protected or detached — leaving everything as is`
    return report
  }

  if (rung(policy.preserve) < rung("commit")) {
    report.reason = `preserve '${policy.preserve}' — leaving the branch and the worktree exactly as they are`
    return report
  }

  const status = git(cwd, ["status", "--porcelain"])
  if (!status.ok) {
    report.reason = "could not read worktree status — leaving everything as is"
    return report
  }
  if (status.stdout.length > 0) {
    const added = git(cwd, ["add", "-A"])
    const commit = added.ok
      ? git(cwd, ["commit", "--no-verify", "-m", "wip: auto-commit — scratchpad archived"], COMMIT_TIMEOUT_MS)
      : added
    if (!commit.ok) {
      report.reason = "could not commit dirty work — leaving the worktree"
      return report
    }
    report.committed = true
  }

  if (rung(policy.preserve) < rung("commit+push")) {
    report.reason = `preserve '${policy.preserve}' — the work is committed locally and nothing is pushed or removed`
    return report
  }

  const push = git(cwd, ["push", "-u", "origin", `HEAD:${branch}`], PUSH_TIMEOUT_MS)
  if (!push.ok) {
    report.reason = "push failed — leaving the worktree so nothing is lost"
    return report
  }
  report.pushed = true
  log(`pushed ${branch} to origin`)

  if (!policy.reclaim) {
    report.reason = "reclaim is off for this profile — the branch is pushed and the directory stays"
    return report
  }

  const gitDir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-dir"]).stdout
  const commonDir = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).stdout
  if (!gitDir || !commonDir || resolve(gitDir) === resolve(commonDir)) {
    report.reason = "main repository checkout — not removing"
    return report
  }

  const mainRepo = dirname(resolve(commonDir))
  const removal = git(mainRepo, ["worktree", "remove", "--force", cwd], REMOVE_TIMEOUT_MS)
  if (!removal.ok) {
    report.reason = "could not remove the worktree (branch is pushed; remove manually)"
    return report
  }
  report.removed = true
  return report
}
