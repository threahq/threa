import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const perfDir = resolve(dirname(fileURLToPath(import.meta.url)))

const allowlist = new Set<string>([])

function collectSourceFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      files.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      files.push(full)
    }
  }
  return files
}

describe("performance instrumentation goes through lib/perf", () => {
  it("has no direct performance.mark/measure or PerformanceObserver outside lib/perf", () => {
    const violations: string[] = []
    for (const file of collectSourceFiles(srcRoot)) {
      if (file.startsWith(perfDir)) continue
      const rel = relative(srcRoot, file)
      if (allowlist.has(rel)) continue

      const lines = readFileSync(file, "utf8").split("\n")
      lines.forEach((line, i) => {
        if (/\bperformance\.(mark|measure)\s*\(/.test(line) || /\bnew PerformanceObserver\s*\(/.test(line)) {
          violations.push(`${rel}:${i + 1}`)
        }
      })
    }

    expect(
      violations,
      `Direct performance-API use outside lib/perf. Route the measurement through ` +
        `\`getPerfCapture()\` / \`usePerfCapture()\` with a name from PERF_MARK_NAMES, ` +
        `or add the file to the allowlist with a reason:\n${violations.join("\n")}`
    ).toEqual([])
  })
})
