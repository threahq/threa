import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "const recent = await MessageRepository.list(db, stream.id, { limit: 20 })",
    flagged: true,
    why: "a latest window by hand",
  },
  {
    code: "const around = await MessageRepository.findSurrounding(db, ws, id, streamId, 5, 0)",
    flagged: true,
    why: "a surrounding window by hand",
  },
  {
    code: "const root = await MessageRepository.findThreadRoot(db, ws, stream)",
    flagged: true,
    why: "the opening read by hand",
  },
  {
    code: "const rows = await MessageRepository.listLatestByIdsBefore(db, ws, streamId, ids, seq, 10)",
    flagged: true,
    why: "a conversation window by hand",
  },
  {
    code: "const message = await MessageRepository.findById(db, ws, id)",
    flagged: false,
    why: "a single message is not a window",
  },
  {
    code: "const { opening, messages } = await MessageWindows.latest(db, stream, 20)",
    flagged: false,
    why: "the owner",
  },
  {
    code: "const items = await repo.list(db, stream.id)",
    flagged: false,
    why: "other repositories",
  },
]

test("threa/message-window-owner flags message windows read around MessageWindows", () => {
  const { actual, expected } = lintCases("message-window-owner", CASES)
  expect(actual).toEqual(expected)
})
