import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const HOLDERS = [{ connectHolders: ["apps/backend/src/features/enclave-runtimes/claim-nudge.ts"] }]

const CASES: LintCase[] = [
  {
    code: 'await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ")',
    flagged: true,
    why: "a hand-rolled BEGIN with an isolation level",
  },
  { code: 'await client.query("COMMIT")', flagged: true, why: "a hand-rolled COMMIT" },
  {
    code: 'await db.query("ROLLBACK").catch(() => {})',
    flagged: true,
    why: "a hand-rolled ROLLBACK with a swallowed error",
  },
  { code: 'await client.query("SAVEPOINT accept_inv")', flagged: true, why: "a hand-rolled SAVEPOINT" },
  {
    code: 'await client.query("RELEASE SAVEPOINT accept_inv")',
    flagged: true,
    why: "a hand-rolled RELEASE SAVEPOINT",
  },
  { code: "await client.query(`  start transaction`)", flagged: true, why: "START TRANSACTION in a template" },
  { code: "await client.query(sql`END`)", flagged: true, why: "END through the sql tag" },
  { code: 'await client.query({ text: "ABORT" })', flagged: true, why: "ABORT through a query config" },
  {
    code: 'const BEGIN_READ_ONLY = "BEGIN READ ONLY"\nawait client.query(BEGIN_READ_ONLY)',
    flagged: true,
    why: "a statement hidden behind a const",
  },
  {
    code: "await client.query(sql`SELECT * FROM streams WHERE id = ${id}`)",
    flagged: false,
    why: "an ordinary statement",
  },
  {
    code: "await client.query(\"SELECT 'BEGIN' AS label\")",
    flagged: false,
    why: "a keyword that is not the statement head",
  },
  {
    code: "await withTransaction(pool, (client) => insert(client), { isolation: 'repeatable read' })",
    flagged: false,
    why: "the owner with options, outside a repository",
  },
  {
    code: "export const Repo = { append: (pool) => withTransaction(pool, (client) => insert(client)) }",
    filename: "apps/backend/src/features/sync/repository.ts",
    flagged: true,
    why: "a repository opening a transaction",
  },
  {
    code: "export const Repo = { read: (pool) => withClient(pool, (client) => select(client)) }",
    filename: "apps/backend/src/features/sync/custom-emoji-repository.ts",
    flagged: true,
    why: "a repository taking a connection",
  },
  {
    code: "export const Repo = { append: (client) => insert(client) }",
    filename: "apps/backend/src/features/sync/repository.ts",
    flagged: false,
    why: "a repository taking the caller's client",
  },
  { code: "const client = await pool.connect()", flagged: true, why: "a raw pool checkout" },
  { code: "const client = await this.listenPool.connect()", flagged: true, why: "a raw checkout off a named pool" },
  { code: "const client = await opts.pool.connect()", flagged: true, why: "a raw checkout off an options pool" },
  { code: "const client = await db.connect()", flagged: true, why: "a raw checkout off a querier named db" },
  {
    code: "const client = await (querier as unknown as { connect(): Promise<PoolClient> }).connect()",
    flagged: true,
    why: "a cast querier checkout",
  },
  { code: "await session.connect()", flagged: false, why: "a provider session is not a pool" },
  { code: "this.socket.connect()", flagged: false, why: "a socket is not a pool" },
  {
    code: "pool.connect((err, client, done) => done())",
    flagged: false,
    why: "the callback form is pg-pool instrumentation, not a checkout",
  },
  {
    code: "this.client = await this.listenPool.connect()",
    filename: "apps/backend/src/features/enclave-runtimes/claim-nudge.ts",
    options: HOLDERS,
    flagged: false,
    why: "a listed LISTEN holder",
  },
  {
    code: "this.client = await this.listenPool.connect()",
    filename: "apps/backend/src/features/enclave-runtimes/other-nudge.ts",
    options: HOLDERS,
    flagged: true,
    why: "a holder list names files, not directories",
  },
  {
    code: 'await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key])',
    flagged: true,
    why: "a hand-written advisory lock in a string",
  },
  {
    code: "await db.query(sql`SELECT pg_advisory_xact_lock(hashtext(${workspaceId}), hashtext(${streamId}))`)",
    flagged: true,
    why: "a two-int advisory lock through the sql tag",
  },
  {
    code: "const LOCK = `SELECT PG_TRY_ADVISORY_XACT_LOCK(${key})`",
    flagged: true,
    why: "a try-lock in a template, in any case",
  },
  {
    code: 'await advisoryXactLock(db, "custom_emojis", workspaceId)',
    flagged: false,
    why: "the owned helper",
  },
  {
    code: 'await client.query("SELECT pg_try_advisory_lock($1, $2)", [high, low])',
    flagged: false,
    why: "a session-level lock, which stays with its holder",
  },
]

test("flags transaction control and connection checkout outside packages/backend-common/src/db", () => {
  const { actual, expected } = lintCases("transaction-owner", CASES, {
    filename: "apps/backend/src/features/streams/service.ts",
  })

  expect(actual).toEqual(expected)
})
