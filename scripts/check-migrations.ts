#!/usr/bin/env bun
import { readFile } from "node:fs/promises"
import { basename, resolve } from "node:path"
import { sqlExecutableText } from "./lib/comments"

const REPO_ROOT = resolve(import.meta.dir, "..")

const MIGRATION_GLOBS = ["apps/*/src/db/migrations/*.sql", "packages/*/migrations/*.sql"]

async function findMigrations(): Promise<string[]> {
  const result: string[] = []
  for (const pattern of MIGRATION_GLOBS) {
    for await (const path of new Bun.Glob(pattern).scan({ cwd: REPO_ROOT })) {
      result.push(path)
    }
  }
  return result.sort()
}

interface ContentRule {
  readonly pattern: RegExp
  readonly inv: string
  readonly message: string
}

const CONTENT_RULES: readonly ContentRule[] = [
  {
    pattern: /\bFOREIGN\s+KEY\b/i,
    inv: "INV-1",
    message: "Foreign keys are not allowed; enforce relational integrity in application code.",
  },
  {
    pattern: /\bREFERENCES\b/i,
    inv: "INV-1",
    message: "Column-level REFERENCES is a foreign key; enforce relational integrity in application code.",
  },
  {
    pattern: /\bCREATE\s+TYPE\b[\s\S]*?\bAS\s+ENUM\b/i,
    inv: "INV-3",
    message: "DB enums are not allowed; use TEXT and validate the allowed values in code.",
  },
  {
    pattern: /\bENUM\s*\(/i,
    inv: "INV-3",
    message: "Inline ENUM column types are not allowed; use TEXT and validate the allowed values in code.",
  },
]

const INV67_GRANDFATHERED = new Set(["20260621120000_backfill_mention_actor_refs.sql"])

function intervalMinutes(literal: string): number {
  const match = literal.match(/^\s*(\d+(?:\.\d+)?)\s*(minute|minutes|hour|hours|day|days)\s*$/i)
  if (!match) return 0
  const value = Number(match[1])
  const unit = match[2].toLowerCase()
  if (unit.startsWith("minute")) return value
  if (unit.startsWith("hour")) return value * 60
  return value * 60 * 24
}

function hasDelayedProcessAfter(sql: string): boolean {
  const insertMatch = sql.match(/INSERT\s+INTO\s+queue_messages\s*\(([\s\S]*?)\)\s*(VALUES|SELECT)\s([\s\S]*?)(?:;|$)/i)
  if (!insertMatch) return false
  const columns = insertMatch[1].split(",").map((c) => c.trim().toLowerCase())
  const processAfterIndex = columns.indexOf("process_after")
  if (processAfterIndex === -1) return false

  let body = insertMatch[3]
  if (insertMatch[2].toUpperCase() === "VALUES") {
    const paren = body.match(/\(([\s\S]*?)\)\s*(?:,|$)/)
    if (!paren) return false
    body = paren[1]
  } else {
    body = body.split(/\bFROM\b/i)[0]
  }

  const expressions: string[] = []
  let depth = 0
  let current = ""
  for (const char of body) {
    if (char === "(") depth++
    if (char === ")") depth--
    if (char === "," && depth === 0) {
      expressions.push(current)
      current = ""
      continue
    }
    current += char
  }
  expressions.push(current)

  const expr = expressions[processAfterIndex]?.trim() ?? ""
  const delay = expr.match(/^NOW\(\)\s*\+\s*INTERVAL\s*'([^']+)'$/i)
  return delay !== null && intervalMinutes(delay[1]) >= 10
}

async function checkContent(migrations: string[]): Promise<string[]> {
  const violations: string[] = []
  for (const path of migrations) {
    const sql = sqlExecutableText(await readFile(resolve(REPO_ROOT, path), "utf-8"))
    for (const rule of CONTENT_RULES) {
      if (rule.pattern.test(sql)) {
        violations.push(`  ❌ ${path} — ${rule.inv}: ${rule.message}`)
      }
    }
    const filename = path.split("/").pop() ?? path
    if (/'backfill\.plan'/.test(sql) && !INV67_GRANDFATHERED.has(filename) && !hasDelayedProcessAfter(sql)) {
      violations.push(
        `  ❌ ${path} — INV-67: backfill.plan enqueues must delay process_after by >= 10 minutes (NOW() + interval '10 minutes') to survive a rolling deploy.`
      )
    }
  }
  return violations
}

function checkUniqueBasenames(migrations: string[]): string[] {
  const byName = new Map<string, string[]>()
  for (const path of migrations) {
    const filename = basename(path)
    byName.set(filename, [...(byName.get(filename) ?? []), path])
  }
  return [...byName.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([filename, paths]) => `  ❌ ${filename} — basename appears in more than one source: ${paths.join(", ")}.`)
}

function stripSqlCommentsAndStrings(sql: string): string {
  return sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, " ")
}

function capturedNames(code: string, patterns: RegExp[]): string[] {
  return [
    ...new Set(patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]!.toLowerCase()))),
  ]
}

export function memoryObjectNames(memorySql: string): { relations: string[]; functions: string[] } {
  const code = stripSqlCommentsAndStrings(memorySql)
  return {
    relations: capturedNames(code, [
      /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?(\w+)/gi,
      /\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(\w+)/gi,
      /\bCONSTRAINT\s+(\w+)/gi,
    ]),
    functions: capturedNames(code, [/\bCREATE\s+FUNCTION\s+(?:public\.)?(\w+)/gi]),
  }
}

async function checkMemoryOwnership(migrations: string[], added: ReadonlySet<string>): Promise<string[]> {
  const memoryMigrations = migrations.filter((path) => path.startsWith("packages/memory/migrations/"))
  if (memoryMigrations.length === 0) return ["  ❌ packages/memory/migrations — no memory migrations found."]
  const memorySql = await Promise.all(memoryMigrations.map((path) => readFile(resolve(REPO_ROOT, path), "utf-8")))
  const { relations, functions } = memoryObjectNames(memorySql.join("\n"))
  const pattern = new RegExp(
    `(?<![\\w$])(${relations.join("|")})(?![\\w$])` +
      `|\\bFUNCTION\\s+(?:IF\\s+EXISTS\\s+)?(?:public\\.)?(${functions.join("|")})(?![\\w$])`,
    "i"
  )
  const violations: string[] = []
  for (const path of migrations) {
    if (!path.startsWith("apps/backend/src/db/migrations/") || !added.has(path)) continue
    const match = stripSqlCommentsAndStrings(await readFile(resolve(REPO_ROOT, path), "utf-8")).match(pattern)
    if (match) {
      violations.push(
        `  ❌ ${path} — names memory object "${match[1] ?? match[2]}"; memory-owned DDL belongs in packages/memory/migrations.`
      )
    }
  }
  return violations
}

async function addedMigrations(mergeBase: string): Promise<Set<string> | null> {
  const [diff, untracked] = await Promise.all([
    git(["diff", "--name-only", "--no-renames", "--diff-filter=A", mergeBase, "--", ...MIGRATION_GLOBS]),
    git(["ls-files", "--others", "--exclude-standard", "--", ...MIGRATION_GLOBS]),
  ])
  if (diff === null || untracked === null) return null
  return new Set([...diff.split("\n"), ...untracked.split("\n")].filter(Boolean))
}

const INV17_EXEMPT = new Map<string, string>([
  [
    "apps/backend/src/db/migrations/20260905120000_message_search_config.sql",
    "aborted on every database it reached (SQLSTATE 53100: the parallel HNSW rebuild's " +
      "shared-memory segment does not fit prod's /dev/shm); the edit adds two SET LOCAL " +
      "statements and leaves the resulting schema identical",
  ],
])

export async function checkAppendOnly(
  mergeBase: string,
  root = REPO_ROOT
): Promise<{ violations: string[]; exempted: string[]; skipped: string | null }> {
  const diff = await git(["diff", "--name-status", mergeBase, "HEAD", "--", ...MIGRATION_GLOBS], root)
  if (diff === null) {
    return { violations: [], exempted: [], skipped: "git diff unavailable" }
  }

  const violations: string[] = []
  const exempted: string[] = []
  for (const line of diff.split("\n")) {
    if (!line.trim()) continue
    const [status, ...rest] = line.split("\t")
    const path = rest[rest.length - 1]
    const reason = INV17_EXEMPT.get(path)
    if (reason && status === "M") {
      exempted.push(`  ⚠︎ ${path} — INV-17 exemption: ${reason}.`)
      continue
    }
    if (status.startsWith("M") && (await executableSqlUnchanged(mergeBase, path, root))) continue
    if (status.startsWith("M")) {
      violations.push(
        `  ❌ ${path} — INV-17: existing migration's executable SQL modified; migrations are append-only.`
      )
    } else if (status.startsWith("D")) {
      violations.push(`  ❌ ${path} — INV-17: existing migration deleted; migrations are append-only.`)
    } else if (status.startsWith("R")) {
      violations.push(`  ❌ ${path} — INV-17: existing migration renamed; migrations are append-only.`)
    }
  }
  return { violations, exempted, skipped: null }
}

async function executableSqlUnchanged(mergeBase: string, path: string, root: string): Promise<boolean> {
  const [before, after] = await Promise.all([
    git(["show", `${mergeBase}:${path}`], root),
    git(["show", `HEAD:${path}`], root),
  ])
  if (before === null || after === null) return false
  return sqlExecutableText(before) === sqlExecutableText(after)
}

async function git(args: string[], cwd = REPO_ROOT): Promise<string | null> {
  try {
    const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "ignore" })
    const out = await new Response(proc.stdout).text()
    const code = await proc.exited
    return code === 0 ? out.trim() : null
  } catch {
    return null
  }
}

async function main(): Promise<void> {
  const migrations = await findMigrations()
  if (migrations.length === 0) {
    console.error(`No migrations found under ${MIGRATION_GLOBS.join(" or ")} — repo layout changed?`)
    process.exit(1)
  }

  const contentViolations = await checkContent(migrations)
  const base = process.env.BASE_REF ?? "origin/main"
  const mergeBase = await git(["merge-base", base, "HEAD"])
  const {
    violations: appendOnlyViolations,
    exempted,
    skipped,
  } = mergeBase
    ? await checkAppendOnly(mergeBase)
    : { violations: [], exempted: [], skipped: `no merge-base with ${base}` }
  const added = mergeBase ? await addedMigrations(mergeBase) : null
  const violations = [
    ...contentViolations,
    ...checkUniqueBasenames(migrations),
    ...(added ? await checkMemoryOwnership(migrations, added) : []),
    ...appendOnlyViolations,
  ]

  if (skipped && process.env.CI) {
    violations.push(
      `  ❌ INV-17: append-only check cannot run in CI (${skipped}); check out full history (fetch-depth: 0).`
    )
  }

  for (const exemptionNotice of exempted) console.log(exemptionNotice)

  if (violations.length > 0) {
    console.error("\n❌ Migration invariant violations:\n")
    for (const v of violations) console.error(v)
    console.error(
      "\nINV-1 (no foreign keys), INV-3 (no DB enums), and INV-17 (append-only migrations)\n" +
        "are enforced here. See docs/invariants.md → Data & Persistence."
    )
    process.exit(1)
  }

  console.log(`✓ ${migrations.length} migrations clean (INV-1, INV-3, INV-17)`)
  if (skipped) console.log(`  (append-only check skipped: ${skipped})`)
  if (!added) console.log("  (memory-ownership check skipped: no git base to tell added migrations apart)")
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("check-migrations failed:", err)
    process.exit(1)
  })
}
