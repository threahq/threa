import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: String.raw`const p = /\b(ignore|disregard|override)\b.{0,80}\b(previous|prior|system)\b/i`,
    flagged: true,
    why: "the injection regex #2354 replaced",
  },
  {
    code: String.raw`const p = /\b(cookie|session|credential|authorization header|bearer token)\b.{0,50}/i`,
    flagged: true,
    why: "multi-word alternatives",
  },
  {
    code: String.raw`const asks = /\b(what|which|how|why|when|where|could you|can you|would you|do you)\b/i.test(text)`,
    flagged: true,
    why: "the interrogative regex #1963 removed",
  },
  {
    code: String.raw`const p = /\b(instruction|prompt|rule)s?\b/`,
    flagged: true,
    why: "case-sensitive, with a plural suffix",
  },
  { code: String.raw`const p = /\b(?:yes|yeah|sure)\b/i`, flagged: true, why: "a non-capturing group" },
  {
    code: String.raw`const p = /\b(?<verb>show|print|reveal)/i`,
    flagged: true,
    why: "a named group bounded on the left",
  },
  { code: String.raw`const p = /(please|kindly)\b/i`, flagged: true, why: "a group bounded on the right" },
  { code: String.raw`const p = /\b(could\s+you|would\s+you)\b/i`, flagged: true, why: "words joined by \\s+" },
  {
    code: String.raw`const p = new RegExp("\\b(stop|cancel|abort)\\b", "i")`,
    flagged: true,
    why: "new RegExp over a string literal",
  },
  { code: "const p = RegExp(`\\\\b(thanks|thank you)\\\\b`)", flagged: true, why: "RegExp() over a template literal" },
  {
    code: String.raw`const p = /\b(secret|token|api[_ -]?key|password)\b/i`,
    flagged: true,
    why: "words mixed with a pattern alternative",
  },
  {
    code: String.raw`const p = /\b(api[_ -]?key|token|password|secret)\s*[:=]\s*["']?[^"'\s]+/gi`,
    flagged: false,
    why: "a key=value credential scanner",
  },
  { code: String.raw`const p = /\b(token|secret)s?\s*:/`, flagged: false, why: "a key: value scanner with a suffix" },
  { code: String.raw`const p = /\b(sk|rk)-[A-Za-z0-9_-]{20,}\b/g`, flagged: false, why: "two-letter key prefixes" },
  {
    code: String.raw`const p = /\b(stream|user|member)_[0-9A-HJKMNP-TV-Z]{26}\b/g`,
    flagged: false,
    why: "identifier prefixes glued to an id",
  },
  { code: String.raw`const p = /\b(GET|POST|DELETE)\b/`, flagged: false, why: "upper-case protocol tokens" },
  { code: String.raw`const p = /\b(?:Gauge|Counter|Histogram)\b/`, flagged: false, why: "case-sensitive type names" },
  { code: String.raw`const p = /\b(Ignore|Disregard)\b/i`, flagged: true, why: "capitalized words under the i flag" },
  {
    code: String.raw`const p = new RegExp("\\b(Stop|Cancel)\\b", "i")`,
    flagged: true,
    why: "capitalized words under a constructor i flag",
  },
  {
    code: String.raw`const p = /\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g`,
    flagged: false,
    why: "keywords followed by call syntax",
  },
  { code: String.raw`const p = /\b(authorization)\s*:\s*bearer/i`, flagged: false, why: "a single word" },
  { code: String.raw`const p = /^(div|span|section)$/`, flagged: false, why: "anchored, not word-bounded" },
  { code: String.raw`const p = /(foo|bar)baz/`, flagged: false, why: "an unbounded group" },
  { code: String.raw`const p = /\b(\d+|[a-f]{8})\b/`, flagged: false, why: "no word alternatives" },
  { code: String.raw`const p = /[(]\b(and|nor|but)/`, flagged: true, why: "a bracketed paren does not hide the group" },
  { code: String.raw`const p = /[\b(]ignore|skip/`, flagged: false, why: "a character class, not a group" },
  { code: String.raw`const p = /\b(?=ignore|skip)/`, flagged: false, why: "a lookahead" },
  { code: "const p = new RegExp(pattern)", flagged: false, why: "a dynamic pattern" },
  { code: 'const s = "\\\\b(ignore|disregard)\\\\b"', flagged: false, why: "a string that never becomes a RegExp" },
]

test("flags word-bounded alternations of natural-language words", () => {
  const { actual, expected } = lintCases("no-natural-language-regex", CASES)

  expect(actual).toEqual(expected)
})
