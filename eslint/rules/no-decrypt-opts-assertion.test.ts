import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "export const opts = { privateKey, recipientKeyId, workspaceId, streamId } as DecryptMessageOpts",
    flagged: true,
    why: "a hand-assembled object asserted to the brand",
  },
  {
    code: "export const opts = fields as unknown as DecryptMessageOpts",
    flagged: true,
    why: "a double assertion through unknown",
  },
  {
    code: "export const opts = fields as envelope.DecryptMessageOpts",
    flagged: true,
    why: "a namespace-qualified brand",
  },
  {
    code: "export const opts = <DecryptMessageOpts>fields",
    flagged: true,
    why: "an angle-bracket assertion",
  },
  {
    code: "export function open(ctx) { if (ctx.ready) return requestStreamName(key, payload, ctx.opts) }",
    flagged: false,
    why: "opts taken from resolveDecryptContext",
  },
  {
    code: "export const fields = { privateKey, recipientKeyId, workspaceId, streamId } as DecryptMessageFields",
    flagged: false,
    why: "the unbranded field shape",
  },
]

test("flags type assertions that forge DecryptMessageOpts", () => {
  const { actual, expected } = lintCases("no-decrypt-opts-assertion", CASES)

  expect(actual).toEqual(expected)
})
