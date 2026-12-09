import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function View() { const x = queryClient.getQueryData(['x']); return <div>{x}</div> }",
    flagged: true,
    why: "a cache read during render",
  },
  {
    code: "const View = memo(function View() { const x = queryClient.getQueryData(['x']); return <div>{x}</div> })",
    flagged: true,
    why: "a cache read in a memo-wrapped component",
  },
  {
    code: "function useX() { const client = useQueryClient(); return client.getQueryData(['x']) }",
    flagged: true,
    why: "a hook reading through an aliased useQueryClient() result",
  },
  {
    code: "function useXs() { return useQueryClient().getQueriesData({ queryKey: ['x'] }) }",
    flagged: true,
    why: "getQueriesData straight off useQueryClient() in a hook",
  },
  {
    code: "function View() { const qc = useQueryClient(); const x = useMemo(() => qc.getQueryData(['x']), [qc]); return <div>{x}</div> }",
    flagged: true,
    why: "a useMemo callback runs during render",
  },
  {
    code: "function useX() { return useQuery({ queryKey: ['x'], queryFn: () => null, enabled: false, staleTime: Infinity }) }",
    flagged: true,
    why: "a hand-rolled cache-only observer",
  },
  {
    code: "function View() { const q = useQuery({ queryKey: ['x'], queryFn: () => queryClient.getQueryData(['x']) }); return <div>{q.data}</div> }",
    flagged: false,
    why: "a queryFn reading the cache",
  },
  {
    code: "function View() { const qc = useQueryClient(); const onClick = () => qc.getQueryData(['x']); return <button onClick={onClick} /> }",
    flagged: false,
    why: "an event handler reads a point-in-time snapshot",
  },
  {
    code: "function useSave() { const qc = useQueryClient(); return useMutation({ onMutate: () => qc.getQueryData(['x']) }) }",
    flagged: false,
    why: "a mutation callback inside a hook",
  },
  {
    code: "function readX() { return queryClient.getQueryData(['x']) }",
    flagged: false,
    why: "outside any component or hook",
  },
  {
    code: "function useX() { const cache = new Map(); return cache.getQueryData(['x']) }",
    flagged: false,
    why: "a receiver that is not a query client",
  },
  {
    code: "function useOlder() { return useInfiniteQuery({ queryKey: ['x'], queryFn: fetchPage, enabled: false }) }",
    flagged: false,
    why: "a manual-fetch query without staleTime: Infinity is not a cache observer",
  },
]

test("flags render-level cache reads and hand-rolled cache observers", () => {
  const { actual, expected } = lintCases("no-queryclient-getquerydata-in-render", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})
