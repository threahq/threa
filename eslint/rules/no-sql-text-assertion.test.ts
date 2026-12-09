import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  { code: `expect(captured.text).toContain("INSERT INTO widgets")`, flagged: true, why: "the canonical form" },
  { code: `expect(sql).toContain("FROM calls")`, flagged: true, why: "subject aliased to `sql`" },
  {
    code: `expect(reRead).toContain("SELECT s.workspace_id")`,
    flagged: true,
    why: "subject named nothing in particular",
  },
  {
    code: `expect(availableQuery).toContain("CASE WHEN i.trigger = 'x' THEN 1 END")`,
    flagged: true,
    why: "`*Query` suffix",
  },
  { code: `expect(captured.text).toContain(expectedSql)`, flagged: true, why: "expected statement built elsewhere" },
  {
    code: `expect(query.text).toContain("workspace_id = $2")`,
    flagged: true,
    why: "fragment with no SQL keyword in it",
  },
  { code: `expect(queries[0]!.text).not.toContain("ORDER BY")`, flagged: true, why: "negated, and indexed" },
  { code: `expect(text).toMatch(/DELETE FROM saved_messages/)`, flagged: true, why: "regex literal, not a string" },
  {
    code: `expect(digest!.text).toContain("Trigger message:")`,
    flagged: false,
    why: "a session digest is not a statement",
  },
  { code: `expect(text).toContain("## Previous sessions")`, flagged: false, why: "bare `text` is prompt text too" },
  { code: `expect(result).toBe("Message from deleted user")`, flagged: false, why: "lowercase `from` is English" },
  {
    code: `expect(err.message).toBe("Can only join public channels")`,
    flagged: false,
    why: "lowercase `join` is English",
  },
  {
    code: `expect(captured.publicKey).toEqual(Buffer.from([1, 2]))`,
    flagged: false,
    why: "`Buffer.from` is not SQL",
  },
  { code: `if (text.includes("INSERT INTO widgets")) return rows`, flagged: false, why: "routing, not asserting" },
]

test("flags assertions on a statement's text and leaves prompt text and query routing alone", () => {
  const { actual, expected } = lintCases("no-sql-text-assertion", CASES, { filename: "case.test.ts" })

  expect(actual).toEqual(expected)
})
