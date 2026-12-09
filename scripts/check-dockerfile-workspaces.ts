#!/usr/bin/env bun
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

const REPO_ROOT = resolve(import.meta.dir, "..")
const NON_ROOT_RUNTIMES: Record<string, string> = {
  "Dockerfile.enclave": "it holds decrypted prompts and the OpenRouter key, so a compromised process must not get root",
}

function finalStageUser(dockerfileContent: string): string | undefined {
  const finalStage = dockerfileContent.split(/^FROM\s/m).at(-1) ?? ""
  return [...finalStage.matchAll(/^USER\s+(\S+)/gm)].at(-1)?.[1]
}

async function findWorkspacePackageJsons(): Promise<string[]> {
  const result: string[] = []
  for (const root of ["apps", "packages"]) {
    const glob = new Bun.Glob(`${root}/*/package.json`)
    for await (const path of glob.scan({ cwd: REPO_ROOT })) {
      result.push(path)
    }
  }
  return result.sort()
}

async function findDockerfilesNeedingChecks(): Promise<string[]> {
  const result: string[] = []
  const glob = new Bun.Glob("Dockerfile*")
  for await (const path of glob.scan({ cwd: REPO_ROOT })) {
    const content = await readFile(resolve(REPO_ROOT, path), "utf-8")
    if (content.includes("bun install --frozen-lockfile")) {
      result.push(path)
    }
  }
  return result.sort()
}

function extractCopiedWorkspaces(dockerfileContent: string): Set<string> {
  const result = new Set<string>()
  for (const line of dockerfileContent.split("\n")) {
    const match = line.match(/^COPY\s+(\S+)\/package\.json\s+\S+\s*$/)
    if (match) {
      result.add(`${match[1]}/package.json`)
    }
  }
  return result
}

async function main(): Promise<void> {
  const bunVersion = (await readFile(resolve(REPO_ROOT, ".bun-version"), "utf-8")).trim()
  const allWorkspaces = await findWorkspacePackageJsons()
  if (allWorkspaces.length === 0) {
    console.error("No workspace package.json files found — repo layout changed?")
    process.exit(1)
  }

  let failed = false
  for (const [dockerfile, reason] of Object.entries(NON_ROOT_RUNTIMES)) {
    const user = finalStageUser(await readFile(resolve(REPO_ROOT, dockerfile), "utf-8"))
    if (!user || /^(root|0)(:|$)/.test(user)) {
      failed = true
      console.error(`❌ ${dockerfile} must end on a non-root USER: ${reason}`)
    }
  }

  const dockerfiles = await findDockerfilesNeedingChecks()
  if (dockerfiles.length === 0) {
    console.log("No Dockerfiles run `bun install --frozen-lockfile`. Nothing to check.")
    process.exit(failed ? 1 : 0)
  }

  for (const dockerfile of dockerfiles) {
    const content = await readFile(resolve(REPO_ROOT, dockerfile), "utf-8")
    const bunImages = [...content.matchAll(/^FROM\s+oven\/bun:([^@\s]+)(?:@\S+)?/gm)]
    if (bunImages.length === 0 || bunImages.some((match) => match[1] !== bunVersion)) {
      failed = true
      console.error(`❌ ${dockerfile} must use oven/bun:${bunVersion} from .bun-version`)
    }
    const copied = extractCopiedWorkspaces(content)
    const missing = allWorkspaces.filter((ws) => !copied.has(ws))
    if (missing.length > 0) {
      failed = true
      console.error(`\n❌ ${dockerfile} is missing workspace package.json COPY lines:`)
      for (const ws of missing) {
        const dir = ws.replace("/package.json", "/")
        console.error(`     COPY ${ws} ${dir}`)
      }
    } else {
      console.log(`✓ ${dockerfile} (${copied.size} workspace${copied.size === 1 ? "" : "s"})`)
    }
  }

  if (failed) {
    process.exit(1)
  }
}

main().catch((err) => {
  console.error("check-dockerfile-workspaces failed:", err)
  process.exit(1)
})
