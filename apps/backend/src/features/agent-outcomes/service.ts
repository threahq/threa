import type { Pool } from "pg"
import {
  DELEGATION_STATUSES,
  DELEGATION_TERMINAL_STATUSES,
  FOLLOW_UP_STATUSES,
  FOLLOW_UP_TERMINAL_STATUSES,
  SUBAGENT_STATUSES,
  SUBAGENT_TERMINAL_STATUSES,
  type AgentOutcomeKind,
  type AgentOutcomeScope,
  type AgentOutcomeState,
  type AgentOutcomeSummary,
  type DelegationStatus,
  type FollowUpStatus,
  type ListAgentOutcomesResponse,
  type SubagentStatus,
} from "@threahq/types"
import { decodeKeysetCursor, encodeKeysetCursor } from "../../lib/keyset-cursor"
import { AgentOutcomeReadRepository, type AgentOutcomeRow } from "./read-repository"

interface Dependencies {
  pool: Pool
}

export interface ListAgentOutcomesParams {
  workspaceId: string
  userId: string
  streamIds?: string[]
  scope?: AgentOutcomeScope
  state: AgentOutcomeState
  kind?: AgentOutcomeKind
  queryText?: string
  cursor?: string
  limit: number
  withCount?: boolean
}

const FOLLOW_UP_TERMINAL: ReadonlySet<string> = new Set(FOLLOW_UP_TERMINAL_STATUSES)
const DELEGATION_TERMINAL: ReadonlySet<string> = new Set(DELEGATION_TERMINAL_STATUSES)
const SUBAGENT_TERMINAL: ReadonlySet<string> = new Set(SUBAGENT_TERMINAL_STATUSES)

export function statusesForState(state: AgentOutcomeState): {
  followUpStatuses?: FollowUpStatus[]
  delegationStatuses?: DelegationStatus[]
  subagentStatuses?: SubagentStatus[]
} {
  if (state === "all") return {}
  const settled = state === "settled"
  return {
    followUpStatuses: FOLLOW_UP_STATUSES.filter((s) => FOLLOW_UP_TERMINAL.has(s) === settled),
    delegationStatuses: DELEGATION_STATUSES.filter((s) => DELEGATION_TERMINAL.has(s) === settled),
    subagentStatuses: SUBAGENT_STATUSES.filter((s) => SUBAGENT_TERMINAL.has(s) === settled),
  }
}

export function isAgendaOrder(state: AgentOutcomeState): boolean {
  return state === "outstanding"
}

function toSummary(row: AgentOutcomeRow): AgentOutcomeSummary {
  const base = {
    id: row.id,
    streamId: row.streamId,
    title: row.title,
    scheduledFor: row.scheduledFor?.toISOString() ?? null,
    claimedByLabel: row.claimedByLabel,
    statusNote: row.statusNote,
    resultMessageId: row.resultMessageId,
    actorType: row.actorType,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
    statusChangedAt: row.statusChangedAt.toISOString(),
    occursAt: row.occursAt.toISOString(),
    anchorEventId: row.anchorEventId,
  }
  switch (row.kind) {
    case "follow_up":
      return { ...base, kind: "follow_up", status: row.status as FollowUpStatus }
    case "delegation":
      return { ...base, kind: "delegation", status: row.status as DelegationStatus }
    case "subagent":
      return {
        ...base,
        kind: "subagent",
        status: row.status as SubagentStatus,
        lastAgentMessageAt: row.lastAgentMessageAt,
      }
  }
}

export function createAgentOutcomeService({ pool }: Dependencies) {
  return {
    async list(params: ListAgentOutcomesParams): Promise<ListAgentOutcomesResponse> {
      const cursor = decodeKeysetCursor(params.cursor)
      const filters = {
        workspaceId: params.workspaceId,
        userId: params.userId,
        streamIds: params.streamIds,
        scope: params.scope,
        kind: params.kind,
        queryText: params.queryText,
        ...statusesForState(params.state),
      }

      const rows = await AgentOutcomeReadRepository.list(pool, {
        ...filters,
        cursor,
        limit: params.limit + 1,
        ascending: isAgendaOrder(params.state),
      })
      const hasMore = rows.length > params.limit
      const visible = hasMore ? rows.slice(0, params.limit) : rows
      const last = visible[visible.length - 1]

      const outstandingCount =
        params.withCount && !cursor
          ? await AgentOutcomeReadRepository.count(pool, { ...filters, ...statusesForState("outstanding") })
          : null

      return {
        items: visible.map(toSummary),
        nextCursor: hasMore && last ? encodeKeysetCursor({ at: last.occursAtKey, id: last.id }) : null,
        outstandingCount,
      }
    },
  }
}

export type AgentOutcomeService = ReturnType<typeof createAgentOutcomeService>
