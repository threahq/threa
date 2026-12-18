import type { QueryConfig } from "pg"
import { AuthoredByKinds } from "@threahq/types"
import { composeSql, sql, type Querier } from "@threahq/backend-common"
import type { MemoryQueryHost } from "../host"

export type MemoAudience =
  | { kind: "users"; userIds: readonly string[] }
  | { kind: "room"; roomStreamId: string | QueryConfig }
  | { kind: "streams"; streamIds: readonly string[]; browses: boolean }

const ALWAYS = sql`TRUE`
const NEVER = sql`FALSE`

function allOf(conditions: readonly QueryConfig[]): QueryConfig {
  return conditions.reduce<QueryConfig>((all, condition) => composeSql`${all} AND ${condition}`, ALWAYS)
}

function audienceBrowsesSql(host: MemoryQueryHost, workspaceId: string, audience: MemoAudience): QueryConfig {
  switch (audience.kind) {
    case "users":
      return audience.userIds.length === 0
        ? NEVER
        : composeSql`NOT ${host.access.anyUserLacksOpenReadSql(
            workspaceId,
            composeSql`SELECT t.id FROM unnest(${audience.userIds as string[]}::text[]) AS t(id)`
          )}`
    case "room":
      return host.access.roomReadersAllBrowseSql(workspaceId, audience.roomStreamId)
    case "streams":
      return audience.browses ? ALWAYS : NEVER
  }
}

export async function audienceBrowses(
  db: Querier,
  host: MemoryQueryHost,
  workspaceId: string,
  audience: MemoAudience
): Promise<boolean> {
  const { rows } = await db.query<{ browses: boolean }>(
    composeSql`SELECT ${audienceBrowsesSql(host, workspaceId, audience)} AS browses`
  )
  return rows[0].browses
}

function legacyAgentMemoVisibleSql(host: MemoryQueryHost, workspaceId: string, audience: MemoAudience): QueryConfig {
  return audience.kind === "streams" ? NEVER : audienceBrowsesSql(host, workspaceId, audience)
}

function sourceReadableSql(host: MemoryQueryHost, workspaceId: string, audience: MemoAudience): QueryConfig {
  switch (audience.kind) {
    case "users":
      return audience.userIds.length === 0
        ? NEVER
        : allOf(audience.userIds.map((userId) => host.access.streamAccessPredicateSql(workspaceId, userId, "prov.id")))
    case "room":
      return composeSql`(pr.id = ${audience.roomStreamId} OR ${host.access.roomReadableWithoutMembershipSql(workspaceId, audience.roomStreamId, "pr")})`
    case "streams":
      return composeSql`(ps.id = ANY(${audience.streamIds as string[]}) OR pr.id = ANY(${audience.streamIds as string[]}))`
  }
}

function audienceVisibleSql(
  host: MemoryQueryHost,
  workspaceId: string,
  audience: MemoAudience,
  memoAlias: string
): QueryConfig {
  const memo = sql`${sql.raw(memoAlias)}`
  return composeSql`(
    CASE
      WHEN COALESCE(cardinality(${memo}.source_stream_ids), 0) = 0
        THEN (${memo}.authored_by_kind <> ${AuthoredByKinds.AGENT} OR ${legacyAgentMemoVisibleSql(host, workspaceId, audience)})
      ELSE (NOT ${memo}.requires_browse OR ${audienceBrowsesSql(host, workspaceId, audience)}) AND NOT EXISTS (
        SELECT 1
        FROM unnest(${memo}.source_stream_ids) AS prov(id)
        LEFT JOIN streams ps ON ps.id = prov.id AND ps.workspace_id = ${workspaceId}
        LEFT JOIN streams pr ON pr.id = CASE WHEN ps.root_stream_id IS NULL THEN ps.id ELSE ps.root_stream_id END AND pr.workspace_id = ${workspaceId}
        WHERE NOT COALESCE(${sourceReadableSql(host, workspaceId, audience)}, FALSE)
      )
    END
  )`
}

export function memoAudienceVisibleSql(
  host: MemoryQueryHost,
  workspaceId: string,
  audiences: readonly MemoAudience[],
  memoAlias: string
): QueryConfig {
  return allOf(audiences.map((audience) => audienceVisibleSql(host, workspaceId, audience, memoAlias)))
}
