import { sql, composeSql, type Querier } from "../../db"
import { effectivelyArchivedSql } from "@threahq/record"
import {
  CONVERSATION_SELECT_FIELDS as SELECT_FIELDS,
  mapRowToConversation,
  type Conversation,
  type ConversationRow,
} from "@threahq/memory"
import { streamAccessPredicateSql } from "../streams"
import {
  ActivityTypes,
  LabelableResourceTypes,
  StreamTypes,
  type ConversationStatus,
  type BoardLens,
} from "@threahq/types"

function boardLensCondSql(lens: BoardLens | undefined, userId: string) {
  if (lens === "mine") {
    return composeSql`AND (
      participant_ids @> ARRAY[${userId}]::text[]
      OR EXISTS (
        SELECT 1 FROM user_activity ua
        WHERE ua.workspace_id = conversations.workspace_id
          AND ua.user_id = ${userId}
          AND ua.activity_type = ${ActivityTypes.MENTION}
          AND ua.message_id = ANY(conversations.message_ids)
      )
    )`
  }
  return sql``
}

function boardScopeCondSql(scopeStreamIds: string[] | undefined) {
  if (!scopeStreamIds || scopeStreamIds.length === 0) return sql``
  return composeSql`AND EXISTS (
    SELECT 1 FROM streams scope_s
    WHERE scope_s.id = conversations.stream_id
      AND scope_s.workspace_id = conversations.workspace_id
      AND CASE WHEN scope_s.root_stream_id IS NULL THEN scope_s.id ELSE scope_s.root_stream_id END = ANY(${scopeStreamIds})
  )`
}

function boardScopeExcludeCondSql(excludeStreamIds: string[] | undefined) {
  if (!excludeStreamIds || excludeStreamIds.length === 0) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM streams ex_s
    WHERE ex_s.id = conversations.stream_id
      AND ex_s.workspace_id = conversations.workspace_id
      AND (
        CASE WHEN ex_s.root_stream_id IS NULL THEN ex_s.id ELSE ex_s.root_stream_id END = ANY(${excludeStreamIds})
        OR ex_s.id = ANY(${excludeStreamIds})
      )
  )`
}

function boardTypeCondSql(scopeStreamTypes: string[] | undefined) {
  if (!scopeStreamTypes || scopeStreamTypes.length === 0) return sql``
  return composeSql`AND EXISTS (
    SELECT 1 FROM streams type_s
    JOIN streams type_root ON type_root.id = CASE WHEN type_s.root_stream_id IS NULL THEN type_s.id ELSE type_s.root_stream_id END
      AND type_root.workspace_id = type_s.workspace_id
    WHERE type_s.id = conversations.stream_id
      AND type_s.workspace_id = conversations.workspace_id
      AND type_root.type = ANY(${scopeStreamTypes})
  )`
}

function boardTypeExcludeCondSql(excludeStreamTypes: string[] | undefined) {
  if (!excludeStreamTypes || excludeStreamTypes.length === 0) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM streams xt_s
    JOIN streams xt_root ON xt_root.id = CASE WHEN xt_s.root_stream_id IS NULL THEN xt_s.id ELSE xt_s.root_stream_id END
      AND xt_root.workspace_id = xt_s.workspace_id
    WHERE xt_s.id = conversations.stream_id
      AND xt_s.workspace_id = conversations.workspace_id
      AND xt_root.type = ANY(${excludeStreamTypes})
  )`
}

function boardLabelMatchSql(userId: string, labelIds: string[]) {
  return composeSql`(
    SELECT 1 FROM label_assignments la
    JOIN streams lbl_s ON lbl_s.id = conversations.stream_id
      AND lbl_s.workspace_id = conversations.workspace_id
    WHERE la.workspace_id = conversations.workspace_id
      AND la.user_id = ${userId}
      AND la.resource_type = ${LabelableResourceTypes.STREAM}
      AND la.label_id = ANY(${labelIds})
      AND la.resource_id IN (lbl_s.id, CASE WHEN lbl_s.root_stream_id IS NULL THEN lbl_s.id ELSE lbl_s.root_stream_id END)
  )`
}

function boardLabelCondSql(userId: string, labelIds: string[] | undefined) {
  if (!labelIds || labelIds.length === 0) return sql``
  return composeSql`AND EXISTS ${boardLabelMatchSql(userId, labelIds)}`
}

function boardLabelExcludeCondSql(userId: string, labelIds: string[] | undefined) {
  if (!labelIds || labelIds.length === 0) return sql``
  return composeSql`AND NOT EXISTS ${boardLabelMatchSql(userId, labelIds)}`
}

function boardHiddenExcludeSql(userId: string) {
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM board_hidden_conversations h
    WHERE h.conversation_id = conversations.id
      AND h.user_id = ${userId}
      AND h.workspace_id = conversations.workspace_id
      AND conversations.last_activity_at <= h.hidden_at
  )`
}

function boardArchivedExcludeSql(showArchived: boolean) {
  if (showArchived) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM streams arch_s
    WHERE arch_s.id = conversations.stream_id
      AND arch_s.workspace_id = conversations.workspace_id
      AND ${sql`${sql.raw(effectivelyArchivedSql("arch_s"))}`}
  )`
}

function boardMutedExcludeSql(userId: string, applyMute: boolean) {
  if (!applyMute) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM board_muted_streams m
    JOIN streams ms ON ms.id = conversations.stream_id
      AND ms.workspace_id = conversations.workspace_id
      AND CASE WHEN ms.root_stream_id IS NULL THEN ms.id ELSE ms.root_stream_id END = m.stream_id
    WHERE m.user_id = ${userId} AND m.workspace_id = conversations.workspace_id
  )`
}

export const ConversationBoardRepository = {
  async findByWorkspaceForViewer(
    db: Querier,
    workspaceId: string,
    userId: string,
    options?: {
      status?: ConversationStatus
      lens?: BoardLens
      scopeStreamIds?: string[]
      scopeStreamTypes?: string[]
      excludeStreamIds?: string[]
      excludeStreamTypes?: string[]
      scopeLabelIds?: string[]
      excludeLabelIds?: string[]
      showArchived?: boolean
      limit?: number
      cursor?: { lastActivityAt: string; id: string }
    }
  ): Promise<Conversation[]> {
    const limit = options?.limit ?? 50
    const fields = sql`${sql.raw(SELECT_FIELDS)}`
    const access = streamAccessPredicateSql(workspaceId, userId, "conversations.stream_id")
    const statusCond = options?.status ? composeSql`AND status = ${options.status}` : sql``
    const lensCond = boardLensCondSql(options?.lens, userId)
    const scopeCond = boardScopeCondSql(options?.scopeStreamIds)
    const typeCond = boardTypeCondSql(options?.scopeStreamTypes)
    const scopeExcludeCond = boardScopeExcludeCondSql(options?.excludeStreamIds)
    const typeExcludeCond = boardTypeExcludeCondSql([...(options?.excludeStreamTypes ?? []), StreamTypes.ASIDE])
    const labelCond = boardLabelCondSql(userId, options?.scopeLabelIds)
    const labelExcludeCond = boardLabelExcludeCondSql(userId, options?.excludeLabelIds)
    const hiddenCond = boardHiddenExcludeSql(userId)
    const archivedCond = boardArchivedExcludeSql(options?.showArchived ?? false)
    const mutedCond = boardMutedExcludeSql(userId, !options?.scopeStreamIds?.length)
    const cursorCond = options?.cursor
      ? composeSql`AND (date_trunc('milliseconds', last_activity_at), id) < (${options.cursor.lastActivityAt}::timestamptz, ${options.cursor.id})`
      : sql``

    const result = await db.query<ConversationRow>(composeSql`
      SELECT ${fields} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND cardinality(message_ids) > 0
        ${statusCond}
        ${lensCond}
        ${scopeCond}
        ${typeCond}
        ${scopeExcludeCond}
        ${typeExcludeCond}
        ${labelCond}
        ${labelExcludeCond}
        ${hiddenCond}
        ${archivedCond}
        ${mutedCond}
        ${cursorCond}
        AND ${access}
      ORDER BY date_trunc('milliseconds', last_activity_at) DESC, id DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToConversation)
  },

  async findByWorkspaceForRoots(
    db: Querier,
    workspaceId: string,
    rootStreamIds: string[],
    options?: {
      status?: ConversationStatus
      limit?: number
      cursor?: { lastActivityAt: string; id: string }
      showArchived?: boolean
    }
  ): Promise<Conversation[]> {
    if (rootStreamIds.length === 0) return []
    const limit = options?.limit ?? 50
    const fields = sql`${sql.raw(SELECT_FIELDS)}`
    const statusCond = options?.status ? composeSql`AND status = ${options.status}` : sql``
    const archivedCond = boardArchivedExcludeSql(options?.showArchived ?? false)
    const cursorCond = options?.cursor
      ? composeSql`AND (date_trunc('milliseconds', last_activity_at), id) < (${options.cursor.lastActivityAt}::timestamptz, ${options.cursor.id})`
      : sql``

    const result = await db.query<ConversationRow>(composeSql`
      SELECT ${fields} FROM conversations
      WHERE workspace_id = ${workspaceId}
        AND cardinality(message_ids) > 0
        ${statusCond}
        ${archivedCond}
        ${cursorCond}
        AND EXISTS (
          SELECT 1
          FROM streams eff_s
          JOIN streams eff_root ON eff_root.id = CASE WHEN eff_s.root_stream_id IS NULL THEN eff_s.id ELSE eff_s.root_stream_id END
          WHERE eff_s.id = conversations.stream_id
            AND eff_s.workspace_id = ${workspaceId}
            AND eff_root.workspace_id = ${workspaceId}
            AND eff_root.id = ANY(${rootStreamIds}::text[])
        )
      ORDER BY date_trunc('milliseconds', last_activity_at) DESC, id DESC
      LIMIT ${limit}
    `)
    return result.rows.map(mapRowToConversation)
  },
}
