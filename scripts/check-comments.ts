#!/usr/bin/env bun
import { execFileSync } from "node:child_process"
import { readFile, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { findComments, languageOf, stripComments } from "./lib/comments"
import { findPublishablePackageDirs } from "./lib/publishable-packages"

const REPO_ROOT = resolve(import.meta.dir, "..")

const EXCLUDED_PREFIXES = [
  "docs/",
  "packages/user-guide/",
  ".agents/skills/frontend-design/",
  ".agents/skills/use-railway/",
  "apps/frontend/public/",
]

const REBUILDS_PROD_DATABASE_ON_ANY_EDIT = ["Dockerfile.postgres"]

function trackedFiles(): string[] {
  const listed = execFileSync("git", ["ls-files"], { cwd: REPO_ROOT, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 })
  return listed
    .split("\n")
    .filter(
      (path) =>
        path &&
        languageOf(path) &&
        !EXCLUDED_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
        !REBUILDS_PROD_DATABASE_ON_ANY_EDIT.includes(path)
    )
}

async function main(): Promise<void> {
  const fix = process.argv.includes("--fix")
  const only = process.argv.slice(2).filter((arg) => !arg.startsWith("--"))
  const published = await findPublishablePackageDirs(REPO_ROOT)
  const files = only.length > 0 ? only : trackedFiles()
  const problems: string[] = []
  const changed: string[] = []
  for (const path of files) {
    const absolute = resolve(REPO_ROOT, path)
    const src = await readFile(absolute, "utf-8")
    const publishedApi = published.some((dir) => path.startsWith(`${dir}/src/`)) && !/\.test\.|\/tests?\//.test(path)
    const spans = findComments(path, src, publishedApi)
    if (spans.length === 0) continue
    if (fix) {
      await writeFile(absolute, stripComments(src, spans))
      changed.push(path)
      continue
    }
    for (const span of spans) {
      const line = src.slice(0, span.start).split("\n").length
      problems.push(`${path}:${line}  ${span.text.split("\n")[0].slice(0, 100)}`)
    }
  }
  if (fix) {
    console.log(changed.join("\n"))
    return
  }
  if (problems.length > 0) {
    console.error(problems.join("\n"))
    console.error(
      `\n❌ ${problems.length} prose comments. Say it in code: a name, a type, an assertion or a test. Tool directives and license headers are allowed.`
    )
    process.exit(1)
  }
}

if (import.meta.main) await main()
