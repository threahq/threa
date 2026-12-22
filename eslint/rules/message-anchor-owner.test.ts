import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: 'const opening = stream.parentAnchorId?.startsWith("msg_") ? stream.parentAnchorId : null',
    flagged: true,
    why: "an anchor prefix test by hand",
  },
  {
    code: "const ids = anchorIds.filter((id) => id.startsWith(`msg_`))",
    flagged: true,
    why: "a template literal prefix",
  },
  {
    code: 'const ids = anchorIds.filter((id) => id?.startsWith("msg_" as const))',
    flagged: true,
    why: "a const-asserted prefix behind optional chaining",
  },
  {
    code: 'const isEvent = anchorId.startsWith("event_")',
    flagged: false,
    why: "other prefixes are not the message rule",
  },
  {
    code: "const opening = anchorMessageId(stream)",
    flagged: false,
    why: "the owner",
  },
]

test("threa/message-anchor-owner flags hand-rolled msg_ prefix tests", () => {
  const { actual, expected } = lintCases("message-anchor-owner", CASES)
  expect(actual).toEqual(expected)
})
