import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function View() { const x = queryClient.getQueryData(['x']); return <div>{x}</div> }",
    flagged: true,
    why: "a cache read during render",
  },
  {
    code: "function View() { const q = useQuery({ queryFn: () => queryClient.getQueryData(['x']) }); return <div>{q.data}</div> }",
    flagged: false,
    why: "the cache-only observer's queryFn",
  },
  {
    code: "function readX() { return queryClient.getQueryData(['x']) }",
    flagged: false,
    why: "outside any component",
  },
]

test("flags queryClient.getQueryData reads in component render", () => {
  const { actual, expected } = lintCases("no-queryclient-getquerydata-in-render", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})
