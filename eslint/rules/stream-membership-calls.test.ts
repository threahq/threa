import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "await StreamMemberRepository.findByStreamAndMember(db, ws, streamId, userId)",
    flagged: true,
    why: "the 8d4882a6a getSession gate",
  },
  {
    code: "await StreamMemberRepository.countMembersNotIn(db, ws, streamId, ids)",
    flagged: true,
    why: "the 4a574d6b5 share privacy check, a method a denylist would have missed",
  },
  {
    code: "await StreamMemberRepository.isMember(db, ws, streamId, userId)",
    flagged: true,
    why: "a membership lookup",
  },
  {
    code: 'import { StreamMemberRepository as Members } from "../streams"\nawait Members.filterMemberIds(db, ws, streamId, ids)',
    flagged: true,
    why: "an aliased import",
  },
  {
    code: "await streamService.participatesViaRoot(ws, streamId, userId)",
    flagged: true,
    why: "a gate on root participation through a destructured service",
  },
  {
    code: "await this.deps.streamService.participatesViaRoot(ws, streamId, userId)",
    flagged: true,
    why: "a gate on root participation through a member chain",
  },
  { code: "await StreamMemberRepository.list(db, ws, { streamId })", flagged: false, why: "listing participants" },
  {
    code: "await StreamMemberRepository.listPaginated(db, ws, streamId, { limit: 50 })",
    flagged: false,
    why: "paging participants",
  },
  {
    code: "await StreamMemberRepository.insert(db, ws, streamId, userId)",
    flagged: false,
    why: "adding a participant",
  },
  {
    code: "await StreamMemberRepository.insertMany(db, ws, streamId, ids)",
    flagged: false,
    why: "adding participants",
  },
  {
    code: "await UserRepository.isMember(db, ws, workosUserId)",
    flagged: false,
    why: "workspace membership is another repository",
  },
  {
    code: "await calendarService.participatesViaRoot(ws, streamId, userId)",
    flagged: false,
    why: "a method of the same name on an unrelated service",
  },
  {
    code: [
      "// eslint-disable-next-line threa/stream-membership-calls -- membership, not access: a member row makes the actor a user author",
      "await StreamMemberRepository.isMember(db, ws, streamId, actorId)",
    ].join("\n"),
    flagged: false,
    why: "a deliberate membership check with a reasoned directive",
  },
]

test("features outside streams use StreamMemberRepository for participation only (INV-62)", () => {
  const { actual, expected } = lintCases("stream-membership-calls", CASES)
  expect(actual).toEqual(expected)
})
