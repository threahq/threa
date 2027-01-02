import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { partitionFiles, resolveRunPlan } from "./test-silent"

describe("resolveRunPlan", () => {
  test("refuses a full local run when no patterns are given", () => {
    expect(resolveRunPlan("backend-unit", [], {})).toEqual({
      action: "refuse",
      message:
        "Refusing to run the full backend-unit suite locally. Pass file paths or patterns to target your change, or --all to run everything. CI runs the full suite on push.",
    })
  })

  test("--all allows the run, takes the lock and is not forwarded", () => {
    expect(resolveRunPlan("backend-unit", ["--all", "--verbose"], {})).toEqual({
      action: "run",
      args: ["--verbose"],
      lock: true,
    })
  })
})

describe("worker runs", () => {
  test("puts the heaviest files on separate workers and never makes an empty one", () => {
    const weights: Record<string, number> = { a: 9, b: 8, c: 3, d: 3, e: 2, f: 1 }
    expect([
      partitionFiles(Object.keys(weights), 3, (file) => weights[file]!),
      partitionFiles(["a", "b"], 4, () => 1),
    ]).toEqual([
      [["a"], ["b", "f"], ["c", "d", "e"]],
      [["a"], ["b"]],
    ])
  })
})

describe("silent runs", () => {
  test("fail when a test file does not load", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "threa-test-silent-load-"))
    try {
      const passing = path.join(dir, "passing.test.ts")
      const broken = path.join(dir, "broken.test.ts")
      writeFileSync(passing, 'import { test } from "bun:test"\ntest("passes", () => {})\n')
      writeFileSync(broken, 'missingHelper("never runs", () => {})\n')

      const run = (...files: string[]) =>
        Bun.spawnSync(["bun", path.join(import.meta.dir, "test-silent.ts"), "backend-unit", ...files], {
          env: { ...process.env, CI: "", TMPDIR: dir },
        })

      expect(run(passing).exitCode).toBe(0)
      const failed = run(passing, broken)
      expect(failed.exitCode).toBe(1)
      expect(failed.stderr.toString()).toContain("missingHelper")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
