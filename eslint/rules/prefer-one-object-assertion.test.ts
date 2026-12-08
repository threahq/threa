import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "expect(result.a).toBe(1)\nexpect(result.b).toBe('x')\nexpect(result.c).toBe(true)",
    flagged: true,
    why: "three field checks on one root",
  },
  {
    code: "test('x', () => {\n  expect(r.a.b).toEqual(1)\n  expect(r.c).toStrictEqual(null)\n  expect(r.d.e.f).toBe(undefined)\n})",
    flagged: true,
    why: "nested paths and every equality matcher",
  },
  {
    code: "expect(rows[0].id).toBe(a)\nexpect(rows[1].id).toBe(b)\nexpect(rows[2].id).toBe(c)",
    flagged: true,
    why: "an element chain",
  },
  {
    code: "expect(row?.a).toBe(1)\nexpect(row!.b).toBe(2)\nexpect(row?.c?.d).toBe(3)",
    flagged: true,
    why: "optional chains and non-null assertions",
  },
  {
    code: "expect(r.a).toBe(-1)\nexpect(r.b).toBe(other.id)\nexpect(r.c).toBe(Status.ACTIVE)",
    flagged: true,
    why: "unary and member values",
  },
  {
    code: "test('x', async () => {\n  await expect(r.a).toBe(1)\n  await expect(r.b).toBe(2)\n  await expect(r.c).toBe(3)\n})",
    flagged: true,
    why: "awaited assertions",
  },
  {
    code: "expect(r.a).toBe(1)\n// why b matters\nexpect(r.b).toBe(2)\nexpect(r.c).toBe(3)",
    flagged: true,
    why: "a comment does not break the run",
  },
  { code: "expect(r.a).toBe(1)\nexpect(r.b).toBe(2)", flagged: false, why: "two checks" },
  {
    code: "expect(a.x).toBe(1)\nexpect(b.x).toBe(2)\nexpect(c.x).toBe(3)",
    flagged: false,
    why: "different roots",
  },
  {
    code: "expect(r).toMatchObject({ a: 1, b: 2, c: 3 })",
    flagged: false,
    why: "the fixed shape",
  },
  {
    code: "expect(r.a).toBe(1)\nexpect(r.b).toBe(2)\nexpect(r.c).not.toBe(3)\nexpect(r.d).toBe(4)",
    flagged: false,
    why: "a .not assertion breaks the run",
  },
  {
    code: "await expect(r.a).resolves.toBe(1)\nawait expect(r.b).resolves.toBe(2)\nawait expect(r.c).resolves.toBe(3)",
    flagged: false,
    why: ".resolves is skipped",
  },
  {
    code: "expect(r.a).toBe(1)\nexpect(r.b).toBe(2)\nexpect(r.id).toMatch(/^x/)\nexpect(r.c).toBe(3)",
    flagged: false,
    why: "an interleaved non-equality matcher breaks the run (accepted bypass)",
  },
  {
    code: "expect(r.a).toEqual({ x: 1 })\nexpect(r.b).toEqual([1])\nexpect(r.c).toBe(f())",
    flagged: false,
    why: "object, array and call values are not simple",
  },
  {
    code: "expect(r.get(0).a).toBe(1)\nexpect(r.get(0).b).toBe(2)\nexpect(r.get(0).c).toBe(3)",
    flagged: false,
    why: "a call inside the subject",
  },
  {
    code: "expect(r[k()].a).toBe(1)\nexpect(r[k()].b).toBe(2)\nexpect(r[k()].c).toBe(3)",
    flagged: false,
    why: "a computed key that is not static",
  },
  { code: "expect(a).toBe(1)\nexpect(a).toBe(1)\nexpect(a).toBe(1)", flagged: false, why: "a bare identifier subject" },
  {
    code: "expect(r.a, 'a').toBe(1)\nexpect(r.b, 'b').toBe(2)\nexpect(r.c, 'c').toBe(3)",
    flagged: false,
    why: "assertions carrying a message",
  },
  {
    code: "expect(r.a).toBe(1)\nexpect(r.b).toBe(2)\nr.reset()\nexpect(r.c).toBe(3)",
    flagged: false,
    why: "a statement between assertions breaks the run",
  },
]

test("flags runs of field-by-field equality checks on one root", () => {
  const { actual, expected } = lintCases("prefer-one-object-assertion", CASES, { filename: "case.test.ts" })

  expect(actual).toEqual(expected)
})
