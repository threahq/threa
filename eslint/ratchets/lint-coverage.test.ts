import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import oxlintConfig from "../../oxlint.config"
import { REPO_ROOT } from "../lib/oxlint"

const SOURCE_FILE = /\.(ts|tsx|mts|cts|astro)$/
const OXLINT_COMMAND = "bun ./node_modules/oxlint/bin/oxlint"
const ESLINT_PACKAGE_RUN = /^bun run --cwd (\S+) lint$/
const QUIET_DIRECTIVES = "--report-unused-disable-directives-severity=off"
const GLOB_CHARACTER = /[*?{}[\]!]/

interface LintRun {
  paths: string[]
  quietDirectives: boolean
  args: string[]
}

interface FilesEntry {
  files?: string[]
}

function scriptsOf(dir: string): Record<string, string> {
  return JSON.parse(readFileSync(path.join(REPO_ROOT, dir, "package.json"), "utf8")).scripts
}

function asDirectory(relative: string): string {
  return relative.endsWith(".ts") || relative.endsWith("/") ? relative : `${relative}/`
}

function oxlintRuns(): LintRun[] {
  return scriptsOf(".")
    ["lint:ox"].split("&&")
    .map((part) => {
      const command = part.trim()
      if (!command.startsWith(OXLINT_COMMAND)) throw new Error(`lint:ox runs something other than oxlint: ${command}`)
      const args = command.slice(OXLINT_COMMAND.length).trim().split(/\s+/)
      const paths = args.filter((arg, index) => !arg.startsWith("-") && args[index - 1] !== "--config")
      return { paths: paths.map(asDirectory), quietDirectives: args.includes(QUIET_DIRECTIVES), args }
    })
}

function eslintRuns(): Array<{ dir: string; paths: string[] }> {
  const steps = scriptsOf(".")
    .lint.split("&&")
    .map((step) => step.trim())
  if (!steps.includes("bun run lint:ox")) throw new Error("the root lint script no longer runs lint:ox")
  return steps.flatMap((step) => {
    const dir = ESLINT_PACKAGE_RUN.exec(step)?.[1]
    if (!dir) return []
    const [binary, ...args] = scriptsOf(dir).lint.split(/\s+/)
    if (binary !== "eslint") return []
    return [{ dir, paths: args.filter((arg) => !arg.startsWith("-")).map((arg) => asDirectory(`${dir}/${arg}`)) }]
  })
}

function staticPrefix(pattern: string): string {
  const segments = pattern.split("/")
  const literal = segments.slice(
    0,
    segments.findIndex((segment) => GLOB_CHARACTER.test(segment))
  )
  return literal.length > 0 ? `${literal.join("/")}/` : ""
}

function unscannedGlobs(files: string[], scanned: string[]): string[] {
  return files.filter((pattern) => {
    const prefix = staticPrefix(pattern)
    return prefix !== "" && !scanned.some((root) => prefix.startsWith(root))
  })
}

function sourceFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr.toString()}`)
  return listed.stdout
    .toString()
    .split("\0")
    .filter((file) => SOURCE_FILE.test(file))
}

function filesOxlintScans(run: LintRun): string[] {
  const result = Bun.spawnSync([process.execPath, "./node_modules/oxlint/bin/oxlint", ...run.args, "--debug=files"], {
    cwd: REPO_ROOT,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode !== 0) throw new Error(`oxlint --debug=files failed: ${result.stderr.toString()}`)
  return result.stdout.toString().split("\n").filter(Boolean)
}

describe("lint coverage", () => {
  test("oxlint scans every first-party source file, so the repo-wide rules reach every tree", () => {
    const scanned = new Set(oxlintRuns().flatMap(filesOxlintScans))
    const missed = sourceFiles().filter((file) => !scanned.has(file))

    expect(missed, "Add the tree holding these files to `lint:ox` in the root package.json.").toEqual([])
  }, 60_000)

  test("oxlint skips unused-directive reports exactly where ESLint lints and reports them itself", () => {
    const quiet = oxlintRuns()
      .filter((run) => run.quietDirectives)
      .flatMap((run) => run.paths)
    const eslintPaths = eslintRuns().flatMap((run) => run.paths)

    expect(quiet.toSorted()).toEqual(eslintPaths.toSorted())
  })

  test("every files glob in a lint config names a tree its linter scans", async () => {
    const oxlintPaths = oxlintRuns().flatMap((run) => run.paths)
    const unscanned: Record<string, string[]> = {
      "oxlint.config.ts": oxlintConfig.overrides.flatMap((entry) => unscannedGlobs(entry.files, oxlintPaths)),
    }
    for (const { dir, paths } of eslintRuns()) {
      const config: FilesEntry[] = (await import(path.join(REPO_ROOT, dir, "eslint.config.js"))).default
      const files = config.flatMap((entry) => (entry.files ?? []).map((pattern) => `${dir}/${pattern}`))
      unscanned[`${dir}/eslint.config.js`] = unscannedGlobs(files, paths)
    }

    expect(unscanned).toEqual(Object.fromEntries(Object.keys(unscanned).map((config) => [config, []])))
  })
})
