import { describe, expect, test } from "bun:test"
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
