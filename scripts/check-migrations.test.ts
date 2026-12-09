import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkAppendOnly, memoryObjectNames } from "./check-migrations"

const repo = mkdtempSync(join(tmpdir(), "check-migrations-"))
const dir = "apps/backend/src/db/migrations"

afterAll(() => rmSync(repo, { recursive: true, force: true }))

function git(...args: string[]): string {
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    { cwd: repo }
  )
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
  return result.stdout.toString().trim()
}

function writeMigration(name: string, sql: string): void {
  writeFileSync(join(repo, dir, name), sql)
}

function commitAll(message: string): string {
  git("add", "-A")
  git("commit", "-q", "-m", message)
  return git("rev-parse", "HEAD")
}

describe("checkAppendOnly", () => {
  test("should pass comment and whitespace edits to an applied migration and fail executable edits", async () => {
    git("init", "-q")
    mkdirSync(join(repo, dir), { recursive: true })
    const fn = "CREATE FUNCTION f() RETURNS int AS $f1$ SELECT 1 -- one $f1$ LANGUAGE sql;\n"
    writeMigration("001_comment.sql", "-- adds t\nCREATE TABLE t (id TEXT);\n")
    writeMigration("002_column.sql", "ALTER TABLE t ADD COLUMN c TEXT;\n")
    writeMigration("003_literal.sql", "INSERT INTO t (id) VALUES ('a b');\n")
    writeMigration("004_function.sql", fn)
    writeMigration("005_deleted.sql", "SELECT 1;\n")
    const base = commitAll("base")

    writeMigration("001_comment.sql", "/* creates t,\n   reworded */\nCREATE TABLE t (\n  id TEXT\n);\n")
    writeMigration("002_column.sql", "ALTER TABLE t ADD COLUMN c INTEGER; -- now an integer\n")
    writeMigration("003_literal.sql", "INSERT INTO t (id) VALUES ('a  b');\n")
    writeMigration("004_function.sql", fn.replace("-- one", "-- two"))
    unlinkSync(join(repo, dir, "005_deleted.sql"))
    writeMigration("006_added.sql", "SELECT 2;\n")
    commitAll("edit")

    expect(await checkAppendOnly(base, repo)).toEqual({
      violations: [
        `  ❌ ${dir}/002_column.sql — INV-17: existing migration's executable SQL modified; migrations are append-only.`,
        `  ❌ ${dir}/003_literal.sql — INV-17: existing migration's executable SQL modified; migrations are append-only.`,
        `  ❌ ${dir}/004_function.sql — INV-17: existing migration's executable SQL modified; migrations are append-only.`,
        `  ❌ ${dir}/005_deleted.sql — INV-17: existing migration deleted; migrations are append-only.`,
      ],
      exempted: [],
      skipped: null,
    })
  })
})

describe("memoryObjectNames", () => {
  test("should name the index a concurrent CREATE INDEX builds, not the CONCURRENTLY keyword", () => {
    const sql = "CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_memos_owner ON memos (owner_id);\n"
    expect(memoryObjectNames(sql)).toEqual({ relations: ["idx_memos_owner"], functions: [] })
  })
})
