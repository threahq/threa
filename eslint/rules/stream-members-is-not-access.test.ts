import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "const q = sql`SELECT sm.stream_id FROM stream_members sm WHERE sm.workspace_id = ${ws} AND sm.member_id = ${userId}`",
    flagged: true,
    why: "a read of raw membership with no access helper",
  },
  {
    code: [
      "const q = sql`SELECT m.id FROM messages m",
      "  LEFT JOIN stream_members sm ON sm.stream_id = m.stream_id AND sm.workspace_id = m.workspace_id AND sm.member_id = ${userId}",
      "  WHERE m.workspace_id = ${ws} AND (sm.member_id IS NOT NULL OR m.stream_id = ANY(${publicIds}))`",
    ].join("\n"),
    flagged: true,
    why: "the 7362de323 shape: access hand-rolled through a LEFT JOIN on stream_members",
  },
  {
    code: "const q = composeSql`u.id IN (SELECT mate.member_id FROM stream_members mate WHERE mate.workspace_id = ${ws})`",
    flagged: true,
    why: "a composeSql fragment with its own SELECT",
  },
  {
    code: 'const q = "SELECT stream_id FROM stream_members WHERE workspace_id = $1 AND member_id = $2"',
    flagged: true,
    why: "a plain string statement",
  },
  {
    code: [
      'const MEMBERS = "JOIN stream_members sm ON sm.stream_id = s.id AND sm.workspace_id = s.workspace_id"',
      "const q = sql`SELECT s.id FROM streams s ${sql.raw(MEMBERS)} WHERE s.workspace_id = ${ws}`",
    ].join("\n"),
    flagged: true,
    why: "stream_members behind a same-file const fragment",
  },
  {
    code: "const q = sql`SELECT s.id FROM streams s WHERE s.workspace_id = ${ws} AND ${streamAccessPredicateSql(ws, userId, 's.id')}`",
    flagged: false,
    why: "no stream_members reference at all",
  },
  {
    code: "const q = sql`SELECT sm.stream_id FROM stream_members sm JOIN streams s ON s.id = sm.stream_id AND s.workspace_id = sm.workspace_id WHERE sm.workspace_id = ${ws} AND ${streamAccessPredicateSql(ws, userId, 's.id')}`",
    flagged: false,
    why: "gated by streamAccessPredicateSql",
  },
  {
    code: "const q = sql`SELECT sm.stream_id FROM stream_members sm WHERE sm.workspace_id = ${ws} AND ${host.access.roomReadableWithoutMembershipSql(ws, room, 'root')}`",
    flagged: false,
    why: "a helper reached through a member expression",
  },
  {
    code: [
      "const readable = streamAccessPredicateSql(ws, viewer, 's.id')",
      "const q = sql`SELECT sm.member_id FROM stream_members sm JOIN streams s ON s.id = sm.stream_id AND s.workspace_id = sm.workspace_id WHERE sm.workspace_id = ${ws} AND ${readable}`",
    ].join("\n"),
    flagged: false,
    why: "a helper bound to a same-file const, the streams/repository.ts:954 shape",
  },
  {
    code: [
      "const filter = composeSql`AND ${rootReadableConditionSql(ws, userId, 'root')}`",
      "const q = sql`SELECT sm.stream_id FROM stream_members sm JOIN streams root ON root.id = sm.stream_id AND root.workspace_id = sm.workspace_id WHERE sm.workspace_id = ${ws} ${filter}`",
    ].join("\n"),
    flagged: false,
    why: "a helper inside a const fragment",
  },
  {
    code: "const q = sql`SELECT sm.stream_id FROM stream_members sm WHERE sm.workspace_id = ${ws} AND ${allOf(ids.map((id) => streamAccessPredicateSql(ws, id, 'sm.stream_id')))}`",
    flagged: false,
    why: "a helper inside a callback argument",
  },
  {
    code: "const q = sql`INSERT INTO stream_members (workspace_id, stream_id, member_id) VALUES (${ws}, ${streamId}, ${userId})`",
    flagged: false,
    why: "an insert is a write",
  },
  {
    code: "const q = sql`UPDATE stream_members SET notification_level = ${level} WHERE workspace_id = ${ws} AND stream_id = ${streamId}`",
    flagged: false,
    why: "an update target is a write",
  },
  {
    code: "const q = sql`DELETE FROM stream_members WHERE workspace_id = ${ws} AND stream_id = ${streamId}`",
    flagged: false,
    why: "a delete target is a write",
  },
  {
    code: "const q = sql`DELETE FROM user_activity a USING stream_members sm WHERE a.workspace_id = ${ws} AND sm.workspace_id = a.workspace_id`",
    flagged: true,
    why: "DELETE … USING stream_members reads membership",
  },
  {
    code: [
      "// eslint-disable-next-line threa/stream-members-is-not-access -- membership, not access: notification levels live on membership rows",
      "const q = sql`SELECT notification_level FROM stream_members WHERE workspace_id = ${ws} AND member_id = ${userId}`",
    ].join("\n"),
    flagged: false,
    why: "a participation read with a reasoned directive",
  },
  {
    code: "const q = sql`SELECT s.id FROM streams s LEFT JOIN stream_members sm ON sm.stream_id = s.id AND sm.workspace_id = s.workspace_id AND sm.member_id = ${userId} WHERE s.workspace_id = ${ws} AND sm.member_id IS NULL AND ${streamAccessPredicateSql(ws, userId, 's.id')}`",
    flagged: false,
    why: "known blind spot: an access-gated statement that also filters on raw membership passes",
  },
]

test("a statement reading stream_members outside the access owners interpolates an access helper (INV-62)", () => {
  const { actual, expected } = lintCases("stream-members-is-not-access", CASES)
  expect(actual).toEqual(expected)
})
