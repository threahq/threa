import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "res.status(404).json({ error: 'Not found' })",
    flagged: true,
    why: "a 4xx JSON body",
  },
  {
    code: "return res.status(500).send('boom')",
    flagged: true,
    why: "a 5xx text body",
  },
  {
    code: "res.status(400).type('text/plain').set('x-a', '1').send('bad')",
    flagged: true,
    why: "header setters between status and body",
  },
  {
    code: "res\n  .status(status)\n  .json({ error })",
    flagged: true,
    why: "a dynamic status could be an error",
  },
  {
    code: "// INV-32-allow\nres.status(400).json({ error: 'invalid_grant' })",
    flagged: true,
    why: "an allow marker without a reason",
  },
  {
    code: "// INV-32-allow: RFC 6749 §5.2 token error body\nres.status(400).json({ error: 'invalid_grant' })",
    flagged: false,
    why: "an allow marker with a reason on the line before",
  },
  {
    code: "res.status(401).send('Invalid signature') // INV-32-allow: Slack reads the plain-text reply",
    flagged: false,
    why: "an allow marker with a reason on the same line",
  },
  {
    code: "res.status(201).json(created)",
    flagged: false,
    why: "a success body",
  },
  {
    code: "res.status(302).send()",
    flagged: false,
    why: "a redirect",
  },
  {
    code: "res.status(404).end()",
    flagged: false,
    why: "a bodiless error for binary routes",
  },
  {
    code: "res.json({ ok: true })",
    flagged: false,
    why: "no status at all",
  },
  {
    code: "res.status(proxyResponse.status)\nres.send(body)",
    flagged: false,
    why: "split statements are not chained",
  },
]

test("error statuses are never written with a body outside the shared error handler", () => {
  const { actual, expected } = lintCases("no-error-status-response", CASES)

  expect(actual).toEqual(expected)
})
