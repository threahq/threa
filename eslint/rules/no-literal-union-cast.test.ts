import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: 'export const status = row.status as "active" | "disabled" | "archived"',
    flagged: true,
    why: "a row value asserted to an inline union",
  },
  {
    code: 'export const types = query.types.split(",") as ("channel" | "dm")[]',
    flagged: true,
    why: "an array of an inline union",
  },
  {
    code: 'export const types = raw as ReadonlyArray<"channel" | "dm">',
    flagged: true,
    why: "a generic array of an inline union",
  },
  {
    code: 'export const mode = value as "abort" | "send_as_is" | null',
    flagged: true,
    why: "a nullable inline union",
  },
  {
    code: 'export const types = raw as ("channel" | "dm")[] | null',
    flagged: true,
    why: "a nullable array of an inline union",
  },
  {
    code: 'export const mode = value as ("abort" | "format") | undefined',
    flagged: true,
    why: "a parenthesized inline union widened with undefined",
  },
  {
    code: 'export const kind = <"user" | "bot">raw',
    flagged: true,
    why: "an angle-bracket assertion",
  },
  {
    code: 'export const kind = raw as unknown as "user" | "bot"',
    flagged: true,
    why: "a double assertion through unknown",
  },
  {
    code: "export const status = personaStatusSchema.parse(row.status)",
    flagged: false,
    why: "parsed through the constant's z.enum",
  },
  {
    code: "export const status = isPersonaStatus(row.status) ? row.status : null",
    flagged: false,
    why: "narrowed with a type guard",
  },
  {
    code: 'export const tab = "members" as "members"',
    flagged: false,
    why: "a single literal is not a set",
  },
  {
    code: "export const size = raw as 1 | 2 | 3",
    flagged: false,
    why: "a numeric union",
  },
  {
    code: 'export const DIRECTIONS = ["up", "down"] as const',
    flagged: false,
    why: "an as const declaration owns its set",
  },
]

test("flags type assertions to inline string-literal unions", () => {
  const { actual, expected } = lintCases("no-literal-union-cast", CASES)

  expect(actual).toEqual(expected)
})
