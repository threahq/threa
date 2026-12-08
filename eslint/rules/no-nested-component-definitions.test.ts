import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function Outer() { function Inner() { return <span /> }; return <Inner /> }",
    flagged: true,
    why: "a function declaration inside a component",
  },
  {
    code: "function Outer() { const Inner = () => <span />; return <Inner /> }",
    flagged: true,
    why: "an arrow component inside a component",
  },
  {
    code: "function Inner() { return <span /> }\nfunction Outer() { return <Inner /> }",
    flagged: false,
    why: "both components at module scope",
  },
  {
    code: "function Outer() { const renderRow = () => <span />; return <div>{renderRow()}</div> }",
    flagged: false,
    why: "a lowercase render helper is not a component",
  },
]

test("flags components defined inside components", () => {
  const { actual, expected } = lintCases("no-nested-component-definitions", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})
