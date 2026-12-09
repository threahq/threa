import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  { code: "describe.skip('x', () => {})", flagged: true, why: "describe.skip" },
  { code: "test.todo('x')", flagged: true, why: "test.todo" },
  { code: "it.only('x', () => {})", flagged: true, why: "it.only" },
  { code: "test.describe.skip('x', () => {})", flagged: true, why: "Playwright test.describe.skip" },
  { code: "test.fixme('x', async () => {})", flagged: true, why: "Playwright test.fixme" },
  { code: "test.fail('x', async () => {})", flagged: true, why: "expected-to-fail test" },
  {
    code: "test('x', async ({ page }) => { test.skip(!(await swControls(page)), 'no worker') })",
    flagged: true,
    why: "a conditional skip inside a test body",
  },
  { code: "it.skipIf(process.env.CI)('x', () => {})", flagged: true, why: "it.skipIf" },
  { code: "test.if(hasDb)('x', () => {})", flagged: true, why: "bun test.if" },
  { code: "describe.runIf(hasDb)('x', () => {})", flagged: true, why: "vitest describe.runIf" },
  { code: "const t = test.skip\nt('x', () => {})", flagged: true, why: "an alias of test.skip" },
  { code: "(slow ? describe.skip : describe)('x', () => {})", flagged: true, why: "a ternary choosing a skip" },
  { code: "test.each([1, 2]).skip('x %d', () => {})", flagged: true, why: "test.each(...).skip" },
  { code: "test['skip']('x', () => {})", flagged: true, why: "a computed string member" },
  { code: "test[`only`]('x', () => {})", flagged: true, why: "a computed template member" },
  {
    code: "import { test as check } from 'bun:test'\ncheck.skip('x', () => {})",
    flagged: true,
    why: "an import alias of test",
  },
  { code: "xit('x', () => {})", flagged: true, why: "xit()" },
  { code: "fdescribe('x', () => {})", flagged: true, why: "fdescribe()" },
  { code: "xdescribe.each([1])('x', () => {})", flagged: true, why: "xdescribe.each" },
  { code: "test('x', () => {}); describe('y', () => {})", flagged: false, why: "plain tests" },
  { code: "test.each([1, 2])('x %d', () => {})", flagged: false, why: "a parameterized test" },
  { code: "test.describe.configure({ mode: 'serial' })", flagged: false, why: "Playwright configure" },
  { code: "test.slow(); test.setTimeout(60_000)", flagged: false, why: "Playwright timing modifiers" },
  { code: "const result = run(); result.skip()", flagged: false, why: "a skip method on an unrelated object" },
  { code: "const steps = { only: 1 }; steps.only", flagged: false, why: "an unrelated .only property" },
  { code: "const fit = (size) => size; render(fit)", flagged: false, why: "a value named fit that is not called" },
  {
    code: "test('x', () => { expect(fit()).toBe(true) }); const fit = () => true",
    flagged: false,
    why: "a local helper named fit",
  },
]

test("flags tests that would not run", () => {
  const { actual, expected } = lintCases("no-disabled-tests", CASES, { filename: "case.test.ts" })

  expect(actual).toEqual(expected)
})
