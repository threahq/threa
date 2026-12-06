import { afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Pool } from "pg"
import { createMigrator } from "./migrations"

const freshDatabase = { query: async () => ({ rows: [] }) } as unknown as Pool
const dirs: string[] = []

function source(...names: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "migrations-"))
  dirs.push(dir)
  for (const name of names) writeFileSync(path.join(dir, name), "SELECT 1;")
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("createMigrator", () => {
  test("should run every source's migrations in one basename order", async () => {
    const legacy = source("20260101000000_a.sql", "20260301000000_c.sql", "notes.md")
    const memory = source("20260201000000_b.sql", "20260401000000_d.sql")

    const pending = await createMigrator(freshDatabase, [legacy, memory]).pending()

    expect(pending.map((migration) => [migration.name, migration.path])).toEqual([
      ["20260101000000_a.sql", path.join(legacy, "20260101000000_a.sql")],
      ["20260201000000_b.sql", path.join(memory, "20260201000000_b.sql")],
      ["20260301000000_c.sql", path.join(legacy, "20260301000000_c.sql")],
      ["20260401000000_d.sql", path.join(memory, "20260401000000_d.sql")],
    ])
  })

  test("should refuse two sources holding the same basename", () => {
    const legacy = source("20260101000000_a.sql")
    const memory = source("20260101000000_a.sql")

    expect(() => createMigrator(freshDatabase, [legacy, memory])).toThrow(
      `Migration 20260101000000_a.sql exists in two sources: ${path.join(legacy, "20260101000000_a.sql")} and ${path.join(memory, "20260101000000_a.sql")}`
    )
  })
})
