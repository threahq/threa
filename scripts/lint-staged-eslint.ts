import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { relative, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const byApp = new Map<string, string[]>()

for (const file of process.argv.slice(2)) {
  const path = relative(root, resolve(file))
  const app = path.match(/^((?:apps|packages)\/[^/]+)\//)?.[1]
  if (!app) continue
  byApp.set(app, [...(byApp.get(app) ?? []), relative(app, path)])
}

let failed = false
for (const [app, files] of byApp) {
  const binary = resolve(root, app, "node_modules/.bin/eslint")
  if (!existsSync(binary)) {
    console.error(`${app} has no eslint installed — run \`bun install\` in it`)
    failed = true
    continue
  }
  const result = spawnSync(binary, files, { cwd: resolve(root, app), stdio: "inherit" })
  if (result.status !== 0) failed = true
}

process.exit(failed ? 1 : 0)
