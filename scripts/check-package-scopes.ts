#!/usr/bin/env bun
/**
 * Lint: every package.json is either unpublishable (`"private": true`) or one of
 * the packages `publish-npm.yml` ships, under `@threahq` — the only npm scope
 * we own.
 *
 * The drift this catches already happened once: the extensions moved to
 * `@threahq` when they went out and the other 23 packages kept `@threa`, an
 * account we cannot write to, while staying publishable.
 */
import { readFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import ts from "typescript"
import { findPublishablePackageDirs } from "./lib/publishable-packages"

const REPO_ROOT = resolve(import.meta.dir, "..")
const SCOPE = "@threahq/"
const PACKAGE_GLOBS = ["apps/*/package.json", "packages/*/package.json", "extensions/*/package.json"]
const SOURCE_GLOB = "src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/
const INSTALLED_DEPENDENCY_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const

interface PackageJson {
  name: string
  private?: boolean
  dependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

async function findPackageJsons(root: string): Promise<string[]> {
  const paths: string[] = []
  for (const pattern of PACKAGE_GLOBS) {
    for await (const path of new Bun.Glob(pattern).scan({ cwd: root })) paths.push(path)
  }
  return paths.sort()
}

function scopedPackageName(specifier: string): string | null {
  if (!specifier.startsWith(SCOPE)) return null
  return specifier.split("/").slice(0, 2).join("/")
}

async function scopedSourceImports(root: string, dir: string): Promise<{ file: string; name: string }[]> {
  const imports: { file: string; name: string }[] = []
  for await (const file of new Bun.Glob(SOURCE_GLOB).scan({ cwd: resolve(root, dir) })) {
    if (TEST_FILE.test(file)) continue
    const src = await readFile(resolve(root, dir, file), "utf-8")
    for (const { fileName } of ts.preProcessFile(src, true, true).importedFiles) {
      const name = scopedPackageName(fileName)
      if (name) imports.push({ file: `${dir}/${file}`, name })
    }
  }
  return imports
}

async function publishedPackageProblems(
  root: string,
  dir: string,
  pkg: PackageJson,
  publishedNames: ReadonlySet<string>
): Promise<string[]> {
  const problems: string[] = []
  if (pkg.private === true) {
    problems.push(`${dir}/package.json (${pkg.name}) is listed in publish-npm.yml but marked "private": true`)
  }
  const declared = new Set(INSTALLED_DEPENDENCY_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
  for (const dependency of [...declared].filter((name) => scopedPackageName(name) === name)) {
    if (!publishedNames.has(dependency)) {
      problems.push(`${dir}/package.json (${pkg.name}) depends on ${dependency}, which is not published to npm`)
    }
  }
  for (const { file, name } of await scopedSourceImports(root, dir)) {
    if (name === pkg.name) continue
    if (!publishedNames.has(name)) {
      problems.push(`${file} imports ${name}, which is not published to npm`)
    } else if (!declared.has(name)) {
      problems.push(`${file} imports ${name}, which ${pkg.name} does not declare in dependencies or peerDependencies`)
    }
  }
  return problems
}

export async function packageScopeProblems(root: string): Promise<{ problems: string[]; summary: string }> {
  const paths = await findPackageJsons(root)
  const publishedDirs = await findPublishablePackageDirs(root)
  const publishedPaths = new Set(publishedDirs.map((dir) => `${dir}/package.json`))
  const packages = new Map<string, PackageJson>()
  for (const path of new Set([...paths, ...publishedPaths])) {
    packages.set(path, JSON.parse(await readFile(resolve(root, path), "utf-8")) as PackageJson)
  }
  const publishedNames = new Set([...publishedPaths].map((path) => packages.get(path)!.name))

  const problems: string[] = []
  for (const [path, pkg] of packages) {
    if (publishedPaths.has(path)) {
      if (!pkg.name.startsWith(SCOPE)) {
        problems.push(`${path} (${pkg.name}) publishes under a scope we do not own — rename it to ${SCOPE}*`)
      }
      problems.push(...(await publishedPackageProblems(root, dirname(path), pkg, publishedNames)))
    } else if (pkg.private !== true) {
      problems.push(`${path} (${pkg.name}) is publishable but publish-npm.yml cannot ship it — add "private": true`)
    }
  }
  return {
    problems,
    summary: `${paths.length} packages: ${publishedPaths.size} publishable under ${SCOPE}, rest private`,
  }
}

async function main(): Promise<void> {
  const { problems, summary } = await packageScopeProblems(REPO_ROOT)
  if (problems.length > 0) {
    console.error("\n❌ package.json publishing problems:")
    for (const problem of problems) console.error(`   ${problem}`)
    process.exit(1)
  }
  console.log(`✓ ${summary}`)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("check-package-scopes failed:", err)
    process.exit(1)
  })
}
