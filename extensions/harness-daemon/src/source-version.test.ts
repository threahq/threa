import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSourceChangeWatch, fingerprintSources } from "./source-version"

const created: string[] = []
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

function packageDir(dependencies: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "harnessd-source-"))
  created.push(dir)
  mkdirSync(join(dir, "pkg", "src"), { recursive: true })
  writeFileSync(join(dir, "pkg", "package.json"), JSON.stringify({ name: "pkg", dependencies }))
  writeFileSync(join(dir, "pkg", "src", "index.ts"), "export const answer = 1\n")
  return join(dir, "pkg")
}

describe("fingerprintSources", () => {
  test("follows content, not mtime: a rewritten-identical file reads as unchanged", () => {
    const dir = packageDir()
    const before = fingerprintSources([join(dir, "src")])
    writeFileSync(join(dir, "src", "index.ts"), "export const answer = 1\n")

    expect(fingerprintSources([join(dir, "src")])).toBe(before)

    writeFileSync(join(dir, "src", "index.ts"), "export const answer = 2\n")
    expect(fingerprintSources([join(dir, "src")])).not.toBe(before)
  })
})

describe("createSourceChangeWatch", () => {
  test("reports a change only once the tree has stopped moving", () => {
    const readings = ["boot", "half-written", "current", "current", "current"]
    let index = 0
    const changed = createSourceChangeWatch(() => readings[index++]!)

    expect([changed(), changed(), changed()]).toEqual([false, false, true])
  })

  test("a tree that comes back to what the process loaded is never a change", () => {
    const readings = ["boot", "other", "boot", "boot"]
    let index = 0
    const changed = createSourceChangeWatch(() => readings[index++]!)

    expect([changed(), changed(), changed()]).toEqual([false, false, false])
  })
})
