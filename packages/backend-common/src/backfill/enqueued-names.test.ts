import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { enqueuedBackfillNames } from "./enqueued-names"

const dirs: string[] = []
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function migrationDir(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "enqueued-names-"))
  dirs.push(dir)
  for (const [name, sql] of Object.entries(files)) writeFileSync(path.join(dir, name), sql)
  return dir
}

const enqueue = (nameExpression: string, from = "FROM workspaces w") =>
  `INSERT INTO queue_messages (id, queue_name, payload)\nSELECT 'q', 'backfill.plan', jsonb_build_object('backfillName', ${nameExpression})\n${from};\n`

describe("enqueuedBackfillNames", () => {
  test("should read literal and VALUES-list names and ignore commented-out enqueues", () => {
    const dir = migrationDir({
      "001_literal.sql": enqueue("'alpha'"),
      "002_values.sql": enqueue("b.name", "FROM workspaces w CROSS JOIN (VALUES ('beta'), ('gamma')) AS b(name)"),
      "003_commented.sql": `-- ${enqueue("'ghost'").replaceAll("\n", " ")}\nSELECT 1;\n`,
      "004_other.sql": "SELECT 'not-a-backfill';\n",
    })
    expect([...enqueuedBackfillNames([dir])].sort()).toEqual(["alpha", "beta", "gamma"])
  })

  test("should throw on an enqueue whose backfill name it cannot read", () => {
    const dir = migrationDir({ "001_param.sql": enqueue("current_setting('app.backfill')") })
    expect(() => enqueuedBackfillNames([dir])).toThrow("001_param.sql enqueues backfill.plan")
  })
})
