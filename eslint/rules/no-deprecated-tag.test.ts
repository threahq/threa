import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "/** @deprecated Use RichInput instead */\nexport const SearchEditor = RichInput",
    flagged: true,
    why: "a one-line JSDoc tag on an alias",
  },
  {
    code: "interface Config {\n  /**\n   * Legacy budget.\n   * @deprecated Prefer `tiers`.\n   */\n  maxActiveTokens?: number\n}",
    flagged: true,
    why: "a tag inside a multi-line TSDoc block on a property",
  },
  { code: "// @deprecated\nexport function old() {}", flagged: true, why: "a line comment tag" },
  { code: "/*@deprecated*/ export type Old = string", flagged: true, why: "a tag with no surrounding space" },
  {
    code: "export const label = '@deprecated'\nexport const doc = `/** @deprecated */`",
    flagged: false,
    why: "the tag text inside string and template literals",
  },
  {
    code: "// eslint-disable-next-line no-console -- see ops@deprecated.example\nconsole.log(1)",
    flagged: false,
    why: "an address that only contains the word",
  },
  {
    code: "/** @param deprecatedName the name callers used to pass */\nexport function rename(deprecatedName: string) {}",
    flagged: false,
    why: "an identifier that starts with deprecated",
  },
  {
    code: "export function rename(next: string) { return next }",
    flagged: false,
    why: "the fixed shape: callers renamed, old name gone",
  },
]

test("flags @deprecated tags in comments", () => {
  const { actual, expected } = lintCases("no-deprecated-tag", CASES)

  expect(actual).toEqual(expected)
})
