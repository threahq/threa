import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"

interface PackageManifest {
  dependencies?: Record<string, string>
}

export function daemonSourceRoots(packageDir = resolve(import.meta.dir, "..")): string[] {
  const manifest: PackageManifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"))
  const roots = [join(packageDir, "src")]
  for (const spec of Object.values(manifest.dependencies ?? {})) {
    if (spec.startsWith("file:")) roots.push(join(resolve(packageDir, spec.slice("file:".length)), "src"))
  }
  return roots.filter((root) => existsSync(root))
}

export function fingerprintSources(roots: string[]): string {
  const parts: string[] = []
  for (const root of roots) collect(root, parts)
  parts.sort()
  return Bun.hash(parts.join("\n")).toString(16)
}

function collect(dir: string, parts: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "node_modules") continue
      collect(path, parts)
      continue
    }
    if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue
    parts.push(`${path}\t${Bun.hash(readFileSync(path)).toString(16)}`)
  }
}

export function createSourceChangeWatch(fingerprint: () => string = defaultFingerprint): () => boolean {
  const booted = fingerprint()
  let previous = booted
  return () => {
    const current = fingerprint()
    const settled = current !== booted && current === previous
    previous = current
    return settled
  }
}

function defaultFingerprint(): string {
  return fingerprintSources(daemonSourceRoots())
}
