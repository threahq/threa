import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { browserTimingProblems } from "./check-browser-timing"

const root = mkdtempSync(join(tmpdir(), "check-browser-timing-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function write(path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), content)
}

describe("browserTimingProblems", () => {
  test("should reject new and increased waitForTimeout calls while allowing lower counts", async () => {
    write("tests/browser/new-file.spec.ts", "await page.waitForTimeout(10)\n")
    write(
      "tests/browser/account-switch.spec.ts",
      "await page.waitForTimeout(1)\nawait page.waitForTimeout(2)\nawait page.waitForTimeout(3)\n"
    )
    write("tests/browser/calls.spec.ts", "await page.waitForTimeout(1)\n")
    write("tests/browser/clean.spec.ts", "await expect(page.getByRole('button')).toBeVisible()\n")

    expect(await browserTimingProblems(root)).toEqual({
      problems: [
        "tests/browser/account-switch.spec.ts: 3 waitForTimeout call(s), baseline 2; wait on a condition instead of sleeping",
        "tests/browser/new-file.spec.ts: 1 waitForTimeout call(s), baseline 0; wait on a condition instead of sleeping",
      ],
      summary: "5 remaining waitForTimeout call(s) across 14 baseline files",
    })
  })
})
