import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { builtinModules } from "node:module"
import { dirname, join, relative, resolve, sep } from "node:path"

// The record contract runs inside hosts that are not Threa, so its source may reach only the
// platform, the shared types, the Postgres driver and node builtins.
const packageRoot = resolve(import.meta.dir, "..")
const srcRoot = join(packageRoot, "src")
const ALLOWED_PACKAGES = ["@threahq/backend-common", "@threahq/types", "pg"]
const BUILTINS = new Set(builtinModules)
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g

function specifiersIn(source: string): string[] {
  return [...source.matchAll(SPECIFIER)].map((match) => match[1]!)
}

function collectSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) return collectSourceFiles(full)
    return entry.endsWith(".ts") ? [full] : []
  })
}

function violation(file: string, specifier: string): string | null {
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier)
    return target === packageRoot || target.startsWith(packageRoot + sep) ? null : "resolves outside packages/record"
  }
  if (specifier.startsWith("apps/") || specifier.includes("/apps/")) return "reaches into apps/"
  if (specifier.startsWith("node:") || BUILTINS.has(specifier) || specifier.startsWith("bun:")) return null
  const allowed = ALLOWED_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`))
  return allowed ? null : "is not an allowed dependency"
}

describe("record package boundary", () => {
  test("imports only backend-common, types, pg and builtins", () => {
    const violations = collectSourceFiles(srcRoot).flatMap((file) =>
      specifiersIn(readFileSync(file, "utf8")).flatMap((specifier) => {
        const reason = violation(file, specifier)
        return reason ? [`${relative(packageRoot, file)}: "${specifier}" ${reason}`] : []
      })
    )

    expect(violations).toEqual([])
  })

  test.each([
    ["../../../apps/backend/src/db", "resolves outside packages/record"],
    ["@threahq/agent-runtime", "is not an allowed dependency"],
    ["squid", "is not an allowed dependency"],
  ])("rejects %p", (specifier, reason) => {
    expect(violation(join(srcRoot, "streams.ts"), specifier)).toBe(reason)
  })

  test("sees every import form", () => {
    const source = [
      'import { a } from "pg"',
      'export * from "node:fs"',
      'import "node:path"',
      'const b = await import("node:os")',
      'const c = require("node:url")',
      "const d = await import(`node:module`)",
    ].join("\n")

    expect(specifiersIn(source)).toEqual(["pg", "node:fs", "node:path", "node:os", "node:url", "node:module"])
  })

  test.each(["./streams", "@threahq/backend-common", "@threahq/types", "pg", "node:fs", "bun:test"])(
    "accepts %p",
    (specifier) => {
      expect(violation(join(srcRoot, "streams.ts"), specifier)).toBeNull()
    }
  )
})
