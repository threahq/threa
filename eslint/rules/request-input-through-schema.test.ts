import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "const types = req.query.stream_type as string[]",
    flagged: true,
    why: "a query field cast before validation",
  },
  {
    code: "const limit = Number(req.query.limit)",
    flagged: true,
    why: "a query field coerced before validation",
  },
  {
    code: "const code = req.query.code || req.body?.code",
    flagged: true,
    why: "body and query fields picked by hand",
  },
  {
    code: "schema.parse({ ...req.query, ...req.body })",
    flagged: true,
    why: "spreading request input into a schema call reshapes it first",
  },
  {
    code: "const data = schema.parse(req.body.payload)",
    flagged: true,
    why: "a sub-field handed to a schema skips validation of the rest",
  },
  {
    code: "req.body.updatedAt = new Date()",
    flagged: true,
    why: "mutating the body",
  },
  {
    code: "const { body } = req",
    flagged: true,
    why: "destructuring the body off the request",
  },
  {
    code: "const { query, params } = request",
    flagged: true,
    why: "destructuring the query off a request named request",
  },
  {
    code: "const payload = JSON.parse(req.body)",
    flagged: true,
    why: "JSON.parse is not a schema",
  },
  {
    code: "const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)",
    flagged: true,
    why: "a raw body narrowed by hand",
  },
  {
    code: "const page = req['query']",
    flagged: true,
    why: "computed access with a literal key",
  },
  {
    code: "const data = schema.parse(req.body ?? fallback)",
    flagged: true,
    why: "a non-empty fallback replaces input the schema never sees",
  },
  {
    code: "const data = validateRequest(schema, req.body)",
    flagged: false,
    why: "the shared validator",
  },
  {
    code: "const data = validateRequest(schema, req.query, invalidRequest('query'))",
    flagged: false,
    why: "the shared validator with an app-owned error",
  },
  {
    code: "const result = schema.safeParse(req.body ?? {})",
    flagged: false,
    why: "a Zod safeParse with an empty-object fallback",
  },
  {
    code: "const result = await schema.parseAsync(req.body!)",
    flagged: false,
    why: "a non-null assertion is not a reshape",
  },
  {
    code: "const result = z.object({ a: z.string() }).safeParseAsync(req.query)",
    flagged: false,
    why: "an inline schema",
  },
  {
    code: "const { workspaceId } = req.params; const id = req.workspaceId",
    flagged: false,
    why: "params and middleware-set fields are out of scope",
  },
  {
    code: "const { rows } = await client.query(sql); const body = created.body",
    flagged: false,
    why: "other receivers named body or query",
  },
]

test("request body and query reach handler code only through a schema", () => {
  const { actual, expected } = lintCases("request-input-through-schema", CASES)

  expect(actual).toEqual(expected)
})
