import { describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pushBranchAndRemoveWorktree } from "./archive-wind-down"

const noLog = () => undefined

function sh(cwd: string, command: string): string {
  const result = Bun.spawnSync(["sh", "-c", command], { cwd, stdout: "pipe", stderr: "pipe" })
  if (result.exitCode !== 0) {
    throw new Error(`'${command}' failed: ${result.stderr.toString()}`)
  }
  return result.stdout.toString().trim()
}

function makeFixture(): { main: string; worktree: string; origin: string } {
  const root = mkdtempSync(join(tmpdir(), "archive-wind-down-"))
  const origin = join(root, "origin.git")
  const main = join(root, "main")
  sh(root, `git init --bare origin.git`)
  sh(root, `git init -b main main`)
  sh(main, `git config user.email t@t && git config user.name t`)
  writeFileSync(join(main, "a.txt"), "a\n")
  sh(main, `git add -A && git commit -m init`)
  sh(main, `git remote add origin ${origin}`)
  sh(main, `git push -u origin main`)
  const worktree = join(root, "wt-feature")
  sh(main, `git worktree add -b feature/archive-test ${worktree}`)
  sh(worktree, `git config user.email t@t && git config user.name t`)
  return { main, worktree, origin }
}

function originHasBranch(origin: string, branch: string): boolean {
  const result = Bun.spawnSync(["git", "-C", origin, "rev-parse", "--verify", `refs/heads/${branch}`], {
    stdout: "pipe",
    stderr: "pipe",
  })
  return result.exitCode === 0
}

describe("pushBranchAndRemoveWorktree", () => {
  test("commits dirty work, pushes the branch, and removes the linked worktree before returning", () => {
    const { worktree, origin } = makeFixture()
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")

    const report = pushBranchAndRemoveWorktree(worktree, noLog)

    expect(report).toMatchObject({ committed: true, pushed: true, removed: true })
    expect(existsSync(worktree)).toBe(false)
    expect(originHasBranch(origin, "feature/archive-test")).toBe(true)
    const pushedMessage = sh(origin, `git log -1 --format=%s feature/archive-test`)
    expect(pushedMessage).toBe("wip: auto-commit — scratchpad archived")
  })

  test("leaves the worktree when the push fails (no remote)", () => {
    const { main, worktree } = makeFixture()
    sh(main, `git remote remove origin`)
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")

    const report = pushBranchAndRemoveWorktree(worktree, noLog)

    expect(report.pushed).toBe(false)
    expect(report.removed).toBe(false)
    expect(report.reason).toContain("push failed")
    expect(existsSync(join(worktree, "wip.txt"))).toBe(true)
  })

  test("refuses to touch main and never removes the main checkout", () => {
    const { main } = makeFixture()
    const report = pushBranchAndRemoveWorktree(main, noLog)
    expect(report.pushed).toBe(false)
    expect(report.removed).toBe(false)
    expect(report.reason).toContain("protected")
  })

  test("pushes from the main checkout on a feature branch but does not remove it", () => {
    const { main, origin } = makeFixture()
    sh(main, `git checkout -b feature/from-main`)
    const report = pushBranchAndRemoveWorktree(main, noLog)
    expect(report.pushed).toBe(true)
    expect(report.removed).toBe(false)
    expect(report.reason).toContain("main repository checkout")
    expect(originHasBranch(origin, "feature/from-main")).toBe(true)
  })

  test("a blocking pre-commit hook does not stop the work being preserved", () => {
    const { worktree, origin } = makeFixture()
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")
    const commonDir = sh(worktree, "git rev-parse --path-format=absolute --git-common-dir")
    const hooks = join(commonDir, "hooks")
    mkdirSync(hooks, { recursive: true })
    const hook = join(hooks, "pre-commit")
    writeFileSync(hook, "#!/bin/sh\necho 'lint failed' >&2\nexit 1\n")
    chmodSync(hook, 0o755)

    const report = pushBranchAndRemoveWorktree(worktree, noLog)

    expect(report).toMatchObject({ committed: true, pushed: true })
    expect(sh(origin, `git log -1 --format=%s feature/archive-test`)).toBe("wip: auto-commit — scratchpad archived")
  })

  test("a git status that cannot run is not proof of a clean tree", () => {
    const { worktree, origin } = makeFixture()
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")
    const gitDir = sh(worktree, "git rev-parse --path-format=absolute --git-dir")
    writeFileSync(join(gitDir, "index"), "not an index\n")

    const report = pushBranchAndRemoveWorktree(worktree, noLog)

    expect(report).toMatchObject({ committed: false, pushed: false, removed: false })
    expect(report.reason).toContain("could not read worktree status")
    expect(originHasBranch(origin, "feature/archive-test")).toBe(false)
    expect(existsSync(join(worktree, "wip.txt"))).toBe(true)
  })
})

describe("pushBranchAndRemoveWorktree under a preserve ceiling", () => {
  test("preserve: none leaves the branch unpushed and the worktree on disk, with a reason", () => {
    const { worktree, origin } = makeFixture()
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")

    const report = pushBranchAndRemoveWorktree(worktree, noLog, { preserve: "none", reclaim: false })

    expect(report).toMatchObject({ committed: false, pushed: false, removed: false })
    expect(report.reason).toContain("preserve 'none'")
    expect(originHasBranch(origin, "feature/archive-test")).toBe(false)
    expect(existsSync(join(worktree, "wip.txt"))).toBe(true)
  })

  test("preserve: commit saves the dirty tree and stops before the push", () => {
    const { worktree, origin } = makeFixture()
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")

    const report = pushBranchAndRemoveWorktree(worktree, noLog, { preserve: "commit", reclaim: false })

    expect(report).toMatchObject({ committed: true, pushed: false, removed: false })
    expect(sh(worktree, "git log -1 --format=%s")).toBe("wip: auto-commit — scratchpad archived")
    expect(originHasBranch(origin, "feature/archive-test")).toBe(false)
    expect(existsSync(worktree)).toBe(true)
  })

  test("reclaim never runs without a successful push, whatever the rung", () => {
    const { worktree, origin } = makeFixture()
    writeFileSync(join(worktree, "wip.txt"), "unsaved work\n")

    const report = pushBranchAndRemoveWorktree(worktree, noLog, { preserve: "commit", reclaim: true })

    expect(report).toMatchObject({ committed: true, pushed: false, removed: false })
    expect(existsSync(join(worktree, "wip.txt"))).toBe(true)
    expect(originHasBranch(origin, "feature/archive-test")).toBe(false)
  })

  test("a protected branch still refuses at the highest rung — the floor is not a policy input", () => {
    const { main } = makeFixture()
    const report = pushBranchAndRemoveWorktree(main, noLog, { preserve: "commit+push", reclaim: true })
    expect(report).toMatchObject({ committed: false, pushed: false, removed: false })
    expect(report.reason).toContain("protected")
    expect(existsSync(main)).toBe(true)
  })
})
