import { readFileSync } from "node:fs"
import { collectMigrationFiles } from "../db/migrations"

const LITERAL_NAME = /'backfillName'\s*,\s*'([^']+)'/g
const COLUMN_NAME = /'backfillName'\s*,\s*[A-Za-z_]/
const SINGLE_LITERAL_VALUES = /\bVALUES\s*((?:\(\s*'[^']+'\s*\)\s*,?\s*)+)/gi
const VALUES_ROW = /'([^']+)'/g

export function enqueuedBackfillNames(migrationDirs: readonly string[]): Set<string> {
  const names = new Set<string>()
  for (const { name, filepath } of collectMigrationFiles(migrationDirs)) {
    const sql = readFileSync(filepath, "utf-8").replace(/--[^\n]*/g, "")
    if (!sql.includes("'backfill.plan'")) continue
    const found = [...sql.matchAll(LITERAL_NAME)].map((match) => match[1]!)
    if (COLUMN_NAME.test(sql)) {
      for (const [, rows] of sql.matchAll(SINGLE_LITERAL_VALUES)) {
        found.push(...[...rows!.matchAll(VALUES_ROW)].map((match) => match[1]!))
      }
    }
    if (found.length === 0) throw new Error(`${name} enqueues backfill.plan but names no backfill a literal can show`)
    for (const backfill of found) names.add(backfill)
  }
  return names
}
