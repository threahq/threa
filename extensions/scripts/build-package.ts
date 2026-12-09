#!/usr/bin/env bun

import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"

const pkgDir = process.cwd()
const repoRoot = resolve(pkgDir, "..", "..")
const dist = join(pkgDir, "dist")
const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"))

if (pkg.private) throw new Error(`${pkg.name} is private; nothing to publish`)
if (!existsSync(join(pkgDir, "README.md"))) throw new Error(`${pkg.name} has no README.md`)

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

function run(cmd: string, args: string[]): void {
  const result = spawnSync(cmd, args, { cwd: pkgDir, stdio: "inherit" })
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (exit ${result.status ?? "signal"})`)
  }
}

const library = pkg.main !== undefined

if (library) {
  run("bun", [
    "build",
    "src/index.ts",
    "--outdir",
    dist,
    "--target",
    "node",
    "--format",
    "esm",
    "--packages",
    "external",
    "--sourcemap=linked",
  ])
}
const bins: Record<string, string> = {}
for (const [name, source] of Object.entries((pkg.bin ?? {}) as Record<string, string>)) {
  if (readFileSync(join(pkgDir, source), "utf8").startsWith("#!")) {
    throw new Error(`${pkg.name}: bin ${source} starts with a shebang; the build adds the node one`)
  }
  const out = `${basename(source).replace(/\.ts$/, "")}.js`
  run("bun", [
    "build",
    source,
    "--outfile",
    join(dist, out),
    "--target",
    "node",
    "--format",
    "esm",
    "--packages",
    "external",
    "--banner",
    "#!/usr/bin/env node",
  ])
  bins[name] = `./${out}`
}
const piExtensions = ((pkg.pi?.extensions ?? []) as string[]).map((source) => {
  const out = `${basename(source).replace(/\.ts$/, "")}.js`
  run("bun", [
    "build",
    source,
    "--outfile",
    join(dist, out),
    "--target",
    "node",
    "--format",
    "esm",
    "--packages",
    "external",
  ])
  return `./${out}`
})
if (library) run(join(repoRoot, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.build.json"])

for (const file of readdirSync(dist).filter((name) => name.endsWith(".d.ts"))) {
  const path = join(dist, file)
  const rewritten = readFileSync(path, "utf8").replace(
    /((?:from\s+|import\()\s*["'])(\.\.?\/[^"']+?)(["'])/g,
    (match, open, specifier, close) => (/\.[cm]?js$/.test(specifier) ? match : `${open}${specifier}.js${close}`)
  )
  writeFileSync(path, rewritten)
}

function publishedDeps(deps: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!deps) return undefined
  return Object.fromEntries(
    Object.entries(deps).map(([name, spec]) => {
      if (!spec.startsWith("file:")) return [name, spec]
      const sibling = JSON.parse(readFileSync(join(pkgDir, spec.slice("file:".length), "package.json"), "utf8"))
      if (sibling.private) throw new Error(`${pkg.name} depends on private package ${sibling.name}`)
      return [name, `^${sibling.version}`]
    })
  )
}

const manifest = {
  name: pkg.name,
  version: pkg.version,
  description: pkg.description,
  license: pkg.license,
  repository: pkg.repository,
  homepage: pkg.homepage,
  bugs: pkg.bugs,
  keywords: pkg.keywords,
  type: "module",
  sideEffects: false,
  main: library ? "./index.js" : undefined,
  types: library ? "./index.d.ts" : undefined,
  exports: library
    ? { ".": { types: "./index.d.ts", import: "./index.js" }, "./package.json": "./package.json" }
    : { "./package.json": "./package.json" },
  bin: Object.keys(bins).length > 0 ? bins : undefined,
  pi: pkg.pi ? { ...pkg.pi, extensions: piExtensions } : undefined,
  engines: pkg.engines,
  os: pkg.os,
  dependencies: publishedDeps(pkg.dependencies),
  peerDependencies: pkg.peerDependencies,
  publishConfig: { access: "public" },
}
const OPTIONAL = new Set(["dependencies", "peerDependencies", "bin", "pi", "os", ...(library ? [] : ["main", "types"])])
for (const [key, value] of Object.entries(manifest)) {
  if (value !== undefined) continue
  if (!OPTIONAL.has(key)) throw new Error(`${pkg.name}: package.json is missing "${key}"`)
  delete manifest[key as keyof typeof manifest]
}
writeFileSync(join(dist, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`)
cpSync(join(pkgDir, "README.md"), join(dist, "README.md"))
cpSync(join(repoRoot, "LICENSE"), join(dist, "LICENSE"))
for (const dir of ["examples", "hermes"]) {
  if (existsSync(join(pkgDir, dir))) cpSync(join(pkgDir, dir), join(dist, dir), { recursive: true })
}

console.log(`built ${pkg.name}@${pkg.version} → ${basename(pkgDir)}/dist`)
