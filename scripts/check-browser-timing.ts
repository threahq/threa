#!/usr/bin/env bun
import { Glob } from "bun"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"

const REPO_ROOT = resolve(import.meta.dir, "..")

const WAIT_FOR_TIMEOUT_BASELINE: Record<string, number> = {
  "tests/browser/account-switch.spec.ts": 2,
  "tests/browser/aside-swipe-mobile.spec.ts": 1,
  "tests/browser/audio-player.spec.ts": 1,
  "tests/browser/auto-read.spec.ts": 2,
  "tests/browser/calls.spec.ts": 3,
  "tests/browser/cold-open-two-states.spec.ts": 1,
  "tests/browser/entry-load-failure.spec.ts": 1,
  "tests/browser/invitation-flow.spec.ts": 1,
  "tests/browser/memo-embed-card.spec.ts": 1,
  "tests/browser/message-edit-unsaved-mobile.spec.ts": 4,
  "tests/browser/panel-tabs.spec.ts": 3,
  "tests/browser/scratchpad-session-commands.spec.ts": 1,
  "tests/browser/stream-search-cycling.spec.ts": 1,
  "tests/browser/unread-marker-open.spec.ts": 2,
}

export async function browserTimingProblems(root: string): Promise<{ problems: string[]; summary: string }> {
  const problems: string[] = []
  let total = 0
  for (const file of [...new Glob("tests/browser/**/*.{ts,tsx}").scanSync({ cwd: root })].sort()) {
    const normalized = file.replaceAll("\\", "/")
    const source = await readFile(resolve(root, normalized), "utf-8")
    const count = source.match(/\bwaitForTimeout\s*\(/g)?.length ?? 0
    if (count === 0) continue
    total += count
    const allowed = WAIT_FOR_TIMEOUT_BASELINE[normalized] ?? 0
    if (count > allowed) {
      problems.push(
        `${normalized}: ${count} waitForTimeout call(s), baseline ${allowed}; wait on a condition instead of sleeping`
      )
    }
  }
  return {
    problems,
    summary: `${total} remaining waitForTimeout call(s) across ${Object.keys(WAIT_FOR_TIMEOUT_BASELINE).length} baseline files`,
  }
}

async function main(): Promise<void> {
  const { problems, summary } = await browserTimingProblems(REPO_ROOT)
  if (problems.length > 0) {
    console.error("\n❌ Browser tests added raw sleeps:")
    for (const problem of problems) console.error(`   ${problem}`)
    process.exit(1)
  }
  console.log(`✓ ${summary}`)
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("check-browser-timing failed:", err)
    process.exit(1)
  })
}
