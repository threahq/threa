import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

export async function findPublishablePackageDirs(repoRoot: string): Promise<string[]> {
  const workflow = await readFile(resolve(repoRoot, ".github/workflows/publish-npm.yml"), "utf-8")
  const choices = workflow.match(/^\s*options:\n((?:\s*- \S+\n)+)/m)
  if (!choices) throw new Error("publish-npm.yml no longer lists its packages as workflow_dispatch choices")
  return [...choices[1].matchAll(/- (\S+)/g)].map(([, dir]) =>
    existsSync(resolve(repoRoot, "extensions", dir)) ? `extensions/${dir}` : `packages/${dir}`
  )
}
