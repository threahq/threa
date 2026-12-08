import { describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run as runThrea } from "../cli"
import { run as runMemory } from "../memory-cli"

const BINS = [
  { bin: "threa", skill: "threa-cli", run: runThrea },
  { bin: "memory", skill: "memory-cli", run: runMemory },
]

for (const { bin, skill, run } of BINS) {
  describe(`${bin} skill`, () => {
    test("install copies SKILL.md into the target skills dir", async () => {
      const target = mkdtempSync(join(tmpdir(), `${bin}-skills-`))
      try {
        const result = await run(["skill", "install", "--target", target, "--json"])
        expect(result.exitCode).toBe(0)
        const payload = JSON.parse(result.stdout) as { destination: string; installed: boolean }
        expect(payload.installed).toBe(true)
        const written = readFileSync(join(target, skill, "SKILL.md"), "utf8")
        expect(written).toContain(`name: ${skill}`)
      } finally {
        rmSync(target, { recursive: true, force: true })
      }
    })
  })
}
