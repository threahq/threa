import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const OWNERS = [{ owners: { "apps/backend/src/features/streams/access.ts": "composes the access predicate" } }]
const SELECT = "await db.query(sql`SELECT id FROM streams WHERE workspace_id = ${workspaceId}`)"

const CASES: LintCase[] = [
  { code: SELECT, flagged: true, why: "a service running SQL" },
  {
    code: 'await client.query("SELECT id FROM streams WHERE id = $1 FOR UPDATE", [id])',
    flagged: true,
    why: "a row lock in a service",
  },
  { code: "await this.pool.query(statement)", flagged: true, why: "SQL held in a variable" },
  { code: SELECT, filename: "apps/backend/src/features/streams/repository.ts", flagged: false, why: "a repository" },
  {
    code: SELECT,
    filename: "apps/backend/src/features/streams/stream-event-repository.ts",
    flagged: false,
    why: "a named *-repository.ts",
  },
  {
    code: SELECT,
    filename: "apps/backend/src/features/streams/repository.helpers.ts",
    flagged: true,
    why: "a file that only starts with repository",
  },
  { code: SELECT, filename: "apps/backend/src/db/index.ts", flagged: false, why: "the db infrastructure" },
  {
    code: SELECT,
    filename: "packages/backend-common/src/queue/claim.ts",
    flagged: false,
    why: "the queue infrastructure",
  },
  { code: SELECT, filename: "packages/record/src/streams.ts", flagged: false, why: "the record package" },
  {
    code: SELECT,
    filename: "apps/backend/src/features/memos/memo-embedding-backfill.ts",
    flagged: false,
    why: "a data backfill",
  },
  {
    code: SELECT,
    filename: "apps/backend/src/features/streams/access.ts",
    options: OWNERS,
    flagged: false,
    why: "a listed owner",
  },
  {
    code: SELECT,
    filename: "apps/backend/src/features/streams/access-check.ts",
    options: OWNERS,
    flagged: true,
    why: "an owner list names files, not prefixes",
  },
  {
    code: 'await client.query("BEGIN")',
    flagged: false,
    why: "transaction control belongs to threa/transaction-owner",
  },
  {
    code: 'await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key])',
    flagged: false,
    why: "a hand-written advisory lock belongs to threa/transaction-owner",
  },
  { code: "await queryClient.query()", flagged: false, why: "a query call with no statement" },
  { code: "const rows = await db.select().from(streams)", flagged: false, why: "no query call" },
]

test("flags SQL execution outside repositories and the SQL infrastructure", () => {
  const { actual, expected } = lintCases("query-in-repository", CASES, {
    filename: "apps/backend/src/features/streams/service.ts",
  })

  expect(actual).toEqual(expected)
})
