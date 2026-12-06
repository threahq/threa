import { describe, test, expect } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

/** A metric with no writer is exposed forever at zero, which reads as a real observation. */

const REPO_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url)).replace(/\/$/, "")
const METRICS_FILE = join(REPO_ROOT, "apps/backend/src/lib/observability/metrics.ts")
const BARREL_FILE = join(REPO_ROOT, "apps/backend/src/lib/observability/index.ts")
const BUNDLE_CONSUMER_ROOT = join(REPO_ROOT, "packages/backend-common/src/queue")
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".turbo"])

function scanRoots(): string[] {
  const roots = [join(REPO_ROOT, "apps/backend/src")]
  const packagesDir = join(REPO_ROOT, "packages")
  for (const pkg of readdirSync(packagesDir).sort()) {
    const src = join(packagesDir, pkg, "src")
    try {
      if (statSync(src).isDirectory()) roots.push(src)
    } catch {
      // package without a src/ tree
    }
  }
  return roots
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out)
      continue
    }
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue
    if (entry.name.endsWith(".test.ts") || entry.name.endsWith(".test.tsx")) continue
    if (full === METRICS_FILE || full === BARREL_FILE) continue
    out.push(full)
  }
}

function definedMetrics(): string[] {
  const source = readFileSync(METRICS_FILE, "utf8")
  const names: string[] = []
  for (const match of source.matchAll(/export const (\w+) = new (?:Gauge|Counter|Histogram|Summary)\b/g)) {
    names.push(match[1])
  }
  return names.sort()
}

const PRODUCER_CALL = "\\s*\\.\\s*(inc|dec|set|observe|startTimer)\\b"
const BUNDLE_SLOT_CALL = "\\s*\\.\\s*(inc|dec|set|observe|startTimer|reset)\\b"

/**
 * Metric bundles handed to a producer that lives elsewhere, e.g. the queue manager's injected `QueueMetrics`.
 * A member is produced only when the bundle is passed somewhere and its slot is written through a `metrics`
 * member inside the bundle's consumer tree; a bare slot name elsewhere (`this.pending.set`) is unrelated.
 */
function injectedMetricBundles(metrics: string[]): Map<string, { slot: string; name: string }[]> {
  const source = readFileSync(METRICS_FILE, "utf8")
  const bundles = new Map<string, { slot: string; name: string }[]>()
  for (const match of source.matchAll(/export const (\w+): \w+ = \{([^}]*)\}/g)) {
    const members = [...match[2].matchAll(/(\w+)\s*:\s*(\w+)/g)]
      .map((m) => ({ slot: m[1], name: m[2] }))
      .filter((member) => metrics.includes(member.name))
    if (members.length > 0) bundles.set(match[1], members)
  }
  return bundles
}

describe("observability metrics", () => {
  test("every registered metric has a producer", () => {
    const metrics = definedMetrics()
    expect(metrics.length).toBeGreaterThan(0)

    const files: string[] = []
    for (const root of scanRoots()) walk(root, files)
    files.sort()

    const bundles = injectedMetricBundles(metrics)
    const passedBundles = new Set<string>()
    const writtenSlots = new Set<string>()
    const referenced = new Set<string>()
    for (const file of files) {
      const source = readFileSync(file, "utf8")
      for (const name of metrics) {
        if (referenced.has(name)) continue
        if (new RegExp(`\\b${name}${PRODUCER_CALL}`).test(source)) referenced.add(name)
      }
      for (const [bundle, members] of bundles) {
        if (new RegExp(`\\b${bundle}\\b`).test(source)) passedBundles.add(bundle)
        if (!file.startsWith(`${BUNDLE_CONSUMER_ROOT}/`)) continue
        for (const { slot } of members) {
          if (new RegExp(`\\bmetrics\\??\\.${slot}\\??${BUNDLE_SLOT_CALL}`).test(source)) writtenSlots.add(slot)
        }
      }
    }
    for (const [bundle, members] of bundles) {
      if (!passedBundles.has(bundle)) continue
      for (const { slot, name } of members) if (writtenSlots.has(slot)) referenced.add(name)
    }

    expect(metrics.filter((name) => !referenced.has(name))).toEqual([])
  })
})
