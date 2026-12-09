import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const STORES_DIR = join(import.meta.dirname, "..", "stores")

const DEVICE_SCOPED: Record<string, string> = {
  "call-prefs-store.ts": "camera/mic layout choices belong to this device, and are not derived from any account's data",
}

function storeWideResets(source: string): string[] {
  return [...source.matchAll(/export function (\w*[Rr]eset\w*)\(\s*\)/g)].map((match) => match[1])
}

describe("account switch store coverage", () => {
  const scopeSource = readFileSync(join(import.meta.dirname, "account-scope.tsx"), "utf8")

  it("should drop every module-scoped store the switch does not otherwise own", () => {
    const missed: string[] = []

    for (const file of readdirSync(STORES_DIR)) {
      if (!file.endsWith(".ts") || file.includes(".test.")) continue
      if (file in DEVICE_SCOPED) continue
      for (const reset of storeWideResets(readFileSync(join(STORES_DIR, file), "utf8"))) {
        if (reset.includes("ForTest")) continue
        if (!scopeSource.includes(`${reset}(`)) missed.push(`${file}: ${reset}`)
      }
    }

    expect(missed).toEqual([])
  })
})
