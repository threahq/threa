import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import type { AgentOutcomeSummary } from "@threahq/types"
import { agentOutcomesApi, type AgentOutcomeFilters } from "@/api/agent-outcomes"

const PAGE_SIZE = 50

const FIRE_GRACE_MS = 5_000
const LATE_RECHECK_MS = 30_000
const LATE_GIVE_UP_MS = 5 * 60_000

export function msUntilNextFollowUpFires(items: readonly AgentOutcomeSummary[], now: number): number | false {
  let soonest: number | false = false
  for (const item of items) {
    if (item.kind !== "follow_up" || item.status !== "pending" || item.scheduledFor === null) continue
    const due = Date.parse(item.scheduledFor)
    if (Number.isNaN(due)) continue
    if (due > now) {
      const wait = due - now + FIRE_GRACE_MS
      if (soonest === false || wait < soonest) soonest = wait
    } else if (now - due < LATE_GIVE_UP_MS && (soonest === false || LATE_RECHECK_MS < soonest)) {
      soonest = LATE_RECHECK_MS
    }
  }
  return soonest
}

const STREAM_PANEL_FILTERS = { kind: "follow_up", scope: "stream" } as const

export const agentOutcomeKeys = {
  all: ["agent-outcomes"] as const,
  workspace: (workspaceId: string, filters: AgentOutcomeFilters) =>
    [...agentOutcomeKeys.all, "workspace", workspaceId, filters] as const,
  stream: (workspaceId: string, streamId: string) =>
    [...agentOutcomeKeys.all, "stream", workspaceId, streamId, STREAM_PANEL_FILTERS] as const,
}

export function useAgentOutcomes(
  workspaceId: string | undefined,
  filters: AgentOutcomeFilters,
  options: { enabled?: boolean } = {}
) {
  return useInfiniteQuery({
    queryKey: agentOutcomeKeys.workspace(workspaceId ?? "", filters),
    enabled: (options.enabled ?? true) && Boolean(workspaceId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      agentOutcomesApi.list(workspaceId!, {
        ...filters,
        limit: filters.limit ?? PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 30_000,
  })
}

export function useStreamAgentOutcomes(workspaceId: string, streamId: string, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: agentOutcomeKeys.stream(workspaceId, streamId),
    queryFn: () =>
      agentOutcomesApi.list(workspaceId, { streamIds: [streamId], ...STREAM_PANEL_FILTERS, limit: PAGE_SIZE }),
    enabled: (options.enabled ?? true) && !!workspaceId && !!streamId,
    refetchInterval: (query) => msUntilNextFollowUpFires(query.state.data?.items ?? [], Date.now()),
  })
}
