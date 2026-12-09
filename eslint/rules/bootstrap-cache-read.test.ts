import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function useStreams(qc, ws) { return qc.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(ws))?.streams }",
    flagged: true,
    why: "getQueryData typed as the workspace bootstrap",
  },
  {
    code: "const bag = (qc, ws, id) => qc.getQueryData(streamKeys.bootstrap(ws, id))?.contextBag",
    flagged: true,
    why: "an untyped getQueryData on a stream bootstrap key",
  },
  {
    code: "const bag = (qc, ws, id) => qc.getQueryData<{ contextBag?: unknown }>(streamKeys.bootstrap(ws, id))?.contextBag",
    flagged: true,
    why: "an inline type argument on a bootstrap key",
  },
  {
    code: "const read = (qc, key) => qc.getQueryData<CachedStreamBootstrap>(key)",
    flagged: true,
    why: "a bootstrap type argument with a key the rule cannot see",
  },
  {
    code: "function useRow(ws, id) { const key = id ? streamKeys.bootstrap(ws, id) : null; return useCacheOnlyQuery(key ?? ['x'])?.stream }",
    flagged: true,
    why: "useCacheOnlyQuery on a bootstrap key held in a local",
  },
  {
    code: "function useCommands(ws) { return useCacheOnlyQuery(['streams', 'bootstrap', ws, ''])?.commands }",
    flagged: true,
    why: "a literal bootstrap key",
  },
  {
    code: "function useFlags(ws) { return useCacheOnlyQuery(workspaceKeys.bootstrap(ws), (b: WorkspaceBootstrap | null) => b?.featureFlags) }",
    flagged: true,
    why: "a cache-only observer selecting from the bootstrap",
  },
  {
    code: "function useMembers(ws, id, api) { return useQuery({ queryKey: streamKeys.bootstrap(ws, id), queryFn: () => api.bootstrap(ws, id) }).data?.members }",
    flagged: true,
    why: "a second fetching observer on the stream bootstrap key",
  },
  {
    code: "const flags = (qc, ws) => qc.getQueriesData({ queryKey: workspaceKeys.bootstrap(ws) })",
    flagged: true,
    why: "getQueriesData filtered to the bootstrap key",
  },
  {
    code: "function useStreams(ws) { return (useCachedWorkspaceBootstrap(ws) as WorkspaceBootstrap | null)?.streams }",
    flagged: true,
    why: "a cast that widens the narrowed bootstrap view",
  },
  {
    code: "function useStream(ws, id) { return (<StreamBootstrap>useCachedStreamBootstrap(ws, id)).stream }",
    flagged: true,
    why: "an angle-bracket cast to the stream bootstrap",
    filename: "case.ts",
  },
  {
    code: "const streamOf = (qc, ws, id) => qc.getQueryState<StreamBootstrap>(streamKeys.bootstrap(ws, id))?.data?.stream",
    flagged: true,
    why: "getQueryState typed as the stream bootstrap",
  },
  {
    code: "const usersOf = (qc, ws) => qc.getQueryState(workspaceKeys.bootstrap(ws))?.data",
    flagged: true,
    why: "the data of the bootstrap query's state",
  },
  {
    code: "function useSettings(ws) { return useCachedWorkspaceBootstrap(ws, (b) => b.workspaceSettings) }",
    flagged: false,
    why: "the typed owner hook",
  },
  {
    code: "const presets = (qc, ws) => readCachedWorkspaceBootstrap(qc, ws, (b) => b.workspaceSettings)",
    flagged: false,
    why: "the typed owner reader outside render",
  },
  {
    code: "function useStreams(ws) { return useCachedWorkspaceBootstrap(ws, workspaceHydrationFallback(['streams'])) }",
    flagged: false,
    why: "the named escape is allowed in lint",
  },
  {
    code: "const patch = (qc, ws, next) => qc.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(ws), (old) => (old ? { ...old, sidebarConfig: next } : old))",
    flagged: false,
    why: "a cache write, which INV-72's write half owns",
  },
  {
    code: "const join = (qc, ws, id, membership) => qc.setQueryData(streamKeys.bootstrap(ws, id), (old: unknown) => ({ ...(old as StreamBootstrap), membership }))",
    flagged: false,
    why: "a cast inside a cache write's updater",
  },
  {
    code: "const seed = (qc, ws) => qc.setQueryData(workspaceKeys.bootstrap(ws), { viewerPermissions: [] } as unknown as WorkspaceBootstrap)",
    flagged: false,
    why: "a cast on the value a cache write seeds",
  },
  {
    code: "const updatedAt = (qc, ws) => qc.getQueryState(workspaceKeys.bootstrap(ws))?.dataUpdatedAt",
    flagged: false,
    why: "query metadata, not bootstrap data",
  },
  {
    code: "const bag = (qc, ws, id) => qc.getQueryData(streamContextBagKey(ws, id))",
    flagged: false,
    why: "a cache read of another key",
  },
  {
    code: "function useEvents(ws, id) { return useQuery({ queryKey: streamKeys.events(ws, id), queryFn: () => [] }) }",
    flagged: false,
    why: "another key from the same factory",
  },
  {
    code: "const stream = (value: unknown) => value as Stream",
    flagged: false,
    why: "a cast to a non-bootstrap type",
  },
]

test("threa/bootstrap-cache-read flags raw bootstrap cache reads and widening casts", () => {
  const { actual, expected } = lintCases("bootstrap-cache-read", CASES)
  expect(actual).toEqual(expected)
})

const FALLBACK_CASES: LintCase[] = [
  {
    code: "function useStreams(ws) { return useCachedWorkspaceBootstrap(ws, workspaceHydrationFallback(['streams'])) }",
    flagged: true,
    why: "a workspace escape counts for the ratchet",
  },
  {
    code: "const pick = streamHydrationFallback(['stream'], (b) => b.stream)",
    flagged: true,
    why: "a stream escape counts for the ratchet",
  },
  {
    code: "function useSettings(ws) { return useCachedWorkspaceBootstrap(ws, (b) => b.workspaceSettings) }",
    flagged: false,
    why: "a narrow read does not count",
  },
]

test("threa/bootstrap-cache-read counts hydration fallbacks when the ratchet asks", () => {
  const { actual, expected } = lintCases("bootstrap-cache-read", FALLBACK_CASES, {
    options: [{ countFallbacks: true }],
  })
  expect(actual).toEqual(expected)
})
