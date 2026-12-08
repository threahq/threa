import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function View() { return <button onClick={() => navigate('/x')}>go</button> }",
    flagged: true,
    why: "navigate() in a button onClick",
  },
  {
    code: "function View() { return <Button onClick={() => { router.push('/x') }}>go</Button> }",
    flagged: true,
    why: "router.push in a Button onClick",
  },
  {
    code: "function View() { return <button onClick={() => setOpen(true)}>open</button> }",
    flagged: false,
    why: "an action",
  },
  {
    code: "function View() { return <button onClick={() => { const later = () => navigate('/x'); schedule(later) }}>go</button> }",
    flagged: false,
    why: "navigation inside a nested function belongs to its own event",
  },
]

test("flags navigation in a button's onClick", () => {
  const { actual, expected } = lintCases("no-button-navigation", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})
