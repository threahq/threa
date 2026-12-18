import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "const q = sql`SELECT root.id FROM streams s JOIN streams root ON root.id = COALESCE(s.root_stream_id, s.id) AND root.workspace_id = s.workspace_id WHERE s.workspace_id = ${ws}`",
    flagged: true,
    why: "the root join that scanned streams once per memo under RLS",
  },
  {
    code: 'const ROOT = "COALESCE(s.root_stream_id, s.id)"',
    flagged: true,
    why: "a plain string fragment",
  },
  {
    code: "const q = sql`SELECT COALESCE(${sql.raw(alias)}.root_stream_id, ${sql.raw(alias)}.id) AS root_id FROM streams ${sql.raw(alias)} WHERE workspace_id = ${ws}`",
    flagged: true,
    why: "an interpolated alias",
  },
  {
    code: "const q = sql`SELECT 1 FROM streams a LEFT JOIN streams b ON b.id = COALESCE(a.root_stream_id, c.root_stream_id) AND b.workspace_id = a.workspace_id WHERE a.workspace_id = ${ws}`",
    flagged: true,
    why: "a fallback other than the stream's own id",
  },
  {
    code: "const q = sql`SELECT root.id FROM streams s JOIN streams root ON root.id = CASE WHEN s.root_stream_id IS NULL THEN s.id ELSE s.root_stream_id END AND root.workspace_id = s.workspace_id WHERE s.workspace_id = ${ws}`",
    flagged: false,
    why: "the CASE form",
  },
  {
    code: "const q = sql`SELECT COALESCE((SELECT r.visibility FROM streams r WHERE r.workspace_id = s.workspace_id AND r.id = s.root_stream_id), s.visibility) FROM streams s WHERE s.workspace_id = ${ws}`",
    flagged: false,
    why: "COALESCE over a subquery that only mentions root_stream_id",
  },
  {
    code: "const q = sql`SELECT COALESCE(s.display_name, s.slug) FROM streams s WHERE s.workspace_id = ${ws} AND s.root_stream_id = ${rootId}`",
    flagged: false,
    why: "COALESCE over other columns beside a plain root_stream_id comparison",
  },
]

test("SQL resolves a stream's root with CASE, never COALESCE over root_stream_id (INV-73)", () => {
  const { actual, expected } = lintCases("no-coalesce-root-stream-id", CASES)
  expect(actual).toEqual(expected)
})
