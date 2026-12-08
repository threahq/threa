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

/**
 * The board-lens WHERE fragment — the SQL half of the seed/pagination filter,
 * kept in lockstep with `matchesBoardLens` (the client's read-side predicate) so
 * a page can't return rows the client then hides. `all`, absent, and any retired
 * lens value still stored on a saved view add nothing — the fragment degrades to
 * the default home, which shows everything.
 */
function boardLensCondSql(lens: BoardLens | undefined, userId: string) {
  if (lens === "mine") {
    // The viewer's own conversations: authored/participating (`participant_ids`,
    // GIN-indexed) OR `@`-mentioned on a primary message (`user_activity`,
    // index-backed). Pinned to `conversations.message_ids` — the SAME set the JS
    // half folds over in `buildBoardPosts` — so the seed boundary and the
    // client's `isMine` render authority can't disagree. Workspace-scoped inside
    // the EXISTS (INV-8); `ActivityTypes.MENTION`, not a literal (INV-33).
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

/**
 * The board's stream-scope WHERE fragment. Scope matches by effective ROOT
 * (`COALESCE(root_stream_id, id)` — the same rule as `streamAccessPredicateSql`),
 * so scoping to a channel keeps conversations anchored in threads under it; a
 * conversation never falls out of its channel's scope just because it lives in
 * a thread. Workspace-scoped inside the EXISTS (INV-8).
 */
function boardScopeCondSql(scopeStreamIds: string[] | undefined) {
  if (!scopeStreamIds || scopeStreamIds.length === 0) return sql``
  return composeSql`AND EXISTS (
    SELECT 1 FROM streams scope_s
    WHERE scope_s.id = conversations.stream_id
      AND scope_s.workspace_id = conversations.workspace_id
      AND COALESCE(scope_s.root_stream_id, scope_s.id) = ANY(${scopeStreamIds})
  )`
}

/**
 * The exclusion twin of {@link boardScopeCondSql}. A conversation is vetoed when
 * its ANCHOR or its effective ROOT is named — root matching drops a channel with
 * everything under it, anchor matching lets one thread be excluded without
 * dropping its channel. Exclusion always wins over an include scope (both are
 * AND'ed). Workspace-scoped inside the EXISTS (INV-8). Mirrored client-side in
 * `use-stable-board-view`'s `matchesExcludedStreams` — keep the anchor-or-root
 * rule identical.
 */
function boardScopeExcludeCondSql(excludeStreamIds: string[] | undefined) {
  if (!excludeStreamIds || excludeStreamIds.length === 0) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM streams ex_s
    WHERE ex_s.id = conversations.stream_id
      AND ex_s.workspace_id = conversations.workspace_id
      AND (
        COALESCE(ex_s.root_stream_id, ex_s.id) = ANY(${excludeStreamIds})
        OR ex_s.id = ANY(${excludeStreamIds})
      )
  )`
}

/**
 * The board's stream-TYPE filter fragment. Matches on the effective root's
 * type (joined via the same `COALESCE(root_stream_id, id)` rule), so a
 * conversation anchored in a thread counts as its root channel/DM — a `types`
 * filter never sees `thread`. Workspace-scoped inside the EXISTS (INV-8).
 */
function boardTypeCondSql(scopeStreamTypes: string[] | undefined) {
  if (!scopeStreamTypes || scopeStreamTypes.length === 0) return sql``
  return composeSql`AND EXISTS (
    SELECT 1 FROM streams type_s
    JOIN streams type_root ON type_root.id = COALESCE(type_s.root_stream_id, type_s.id)
      AND type_root.workspace_id = type_s.workspace_id
    WHERE type_s.id = conversations.stream_id
      AND type_s.workspace_id = conversations.workspace_id
      AND type_root.type = ANY(${scopeStreamTypes})
  )`
}

/** The exclusion twin of {@link boardTypeCondSql}: veto by effective-root type. */
function boardTypeExcludeCondSql(excludeStreamTypes: string[] | undefined) {
  if (!excludeStreamTypes || excludeStreamTypes.length === 0) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM streams xt_s
    JOIN streams xt_root ON xt_root.id = COALESCE(xt_s.root_stream_id, xt_s.id)
      AND xt_root.workspace_id = xt_s.workspace_id
    WHERE xt_s.id = conversations.stream_id
      AND xt_s.workspace_id = conversations.workspace_id
      AND xt_root.type = ANY(${excludeStreamTypes})
  )`
}

/**
 * EXISTS body shared by the board's label include/exclude filters: does the
 * VIEWER have one of `labelIds` on the conversation's anchor stream or its
 * effective root? Labels are owner-scoped, so the filter is per-viewer by
 * construction (like mute). Assignments of an archived label are deleted inside
 * the label-archive transaction, so no archived-label join is needed.
 * Workspace-scoped inside the EXISTS (INV-8). Mirrored client-side in
 * `use-stable-board-view`'s label matchers — keep the anchor-or-root rule
 * identical.
 */
function boardLabelMatchSql(userId: string, labelIds: string[]) {
  return composeSql`(
    SELECT 1 FROM label_assignments la
    JOIN streams lbl_s ON lbl_s.id = conversations.stream_id
      AND lbl_s.workspace_id = conversations.workspace_id
    WHERE la.workspace_id = conversations.workspace_id
      AND la.user_id = ${userId}
      AND la.resource_type = ${LabelableResourceTypes.STREAM}
      AND la.label_id = ANY(${labelIds})
      AND la.resource_id IN (lbl_s.id, COALESCE(lbl_s.root_stream_id, lbl_s.id))
  )`
}

/** Label scope: only conversations whose anchor/root carries one of the viewer's labels. */
function boardLabelCondSql(userId: string, labelIds: string[] | undefined) {
  if (!labelIds || labelIds.length === 0) return sql``
  return composeSql`AND EXISTS ${boardLabelMatchSql(userId, labelIds)}`
}

/** Label veto: drop conversations whose anchor/root carries one of the viewer's labels. */
function boardLabelExcludeCondSql(userId: string, labelIds: string[] | undefined) {
  if (!labelIds || labelIds.length === 0) return sql``
  return composeSql`AND NOT EXISTS ${boardLabelMatchSql(userId, labelIds)}`
}

/**
 * Per-viewer hide exclusion. A hidden
 * conversation is suppressed UNLESS it revived — `last_activity_at` passing the
 * `hidden_at` watermark un-hides it (mirrored client-side in
 * `use-stable-board-view`; keep the `<=` boundary identical to avoid the SQL/JS
 * lockstep drift Map C flags).
 */
function boardHiddenExcludeSql(userId: string) {
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM board_hidden_conversations h
    WHERE h.conversation_id = conversations.id
      AND h.user_id = ${userId}
      AND h.workspace_id = conversations.workspace_id
      AND conversations.last_activity_at <= h.hidden_at
  )`
}

/**
 * Archived-stream exclusion, matched by effective ROOT
 * (`COALESCE(root_stream_id, id)`, mirroring `boardScopeCondSql`). Archiving
 * marks only the root row — a thread inherits its root's lifecycle (INV-62) — so
 * a conversation is archived exactly when its effective root is. Skipped when
 * `showArchived` is true (the viewer opted into seeing archived cards);
 * otherwise the board's default hides them. The projection stamps each surviving
 * card's effective-root archived state onto `BoardPost.rootArchived`, which the
 * client's `use-stable-board-view` reads to re-hide archived cards the instant
 * the viewer toggles archived back off — keep the effective-root rule identical.
 */
function boardArchivedExcludeSql(showArchived: boolean) {
  if (showArchived) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM streams arch_s
    WHERE arch_s.id = conversations.stream_id
      AND arch_s.workspace_id = conversations.workspace_id
      AND ${sql`${sql.raw(effectivelyArchivedSql("arch_s"))}`}
  )`
}

/**
 * Per-viewer stream mute exclusion, matched by effective ROOT
 * (`COALESCE(root_stream_id, id)`, mirroring `boardScopeCondSql`). Skipped when
 * `applyMute` is false: an explicit `?in=` stream scope names streams the viewer
 * asked for, so mute doesn't fight it; mute still applies under no-scope and
 * under a type (`?is=`) scope.
 */
function boardMutedExcludeSql(userId: string, applyMute: boolean) {
  if (!applyMute) return sql``
  return composeSql`AND NOT EXISTS (
    SELECT 1 FROM board_muted_streams m
    JOIN streams ms ON ms.id = conversations.stream_id
      AND ms.workspace_id = conversations.workspace_id
      AND COALESCE(ms.root_stream_id, ms.id) = m.stream_id
    WHERE m.user_id = ${userId} AND m.workspace_id = conversations.workspace_id
  )`
}

export const ConversationBoardRepository = {
  /**
   * Cross-stream conversation feed for the workspace board. Differs from
   * `ConversationRepository.findByWorkspace` in three board-critical ways:
   *  - access-filtered in SQL via the canonical thread→root predicate (INV-62),
   *    so the LIMIT counts only conversations the viewer can actually read;
   *  - empty resolved shells (`cardinality(message_ids) = 0`, left behind when a
   *    conversation's last message is reassigned away) are excluded so the board
   *    shows real topics, not tombstones; and
   *  - keyset-paginated on the total order `(last_activity_at, id) DESC` so the
   *    full board is reachable a page at a time instead of silently truncating
   *    at the first page. `id` is the tiebreaker that makes the order total (and
   *    the cursor unambiguous) when timestamps collide.
   *
   * `composeSql` (not `sql`) because the access predicate and the optional
   * status/cursor conditions are nested fragments; `SELECT_FIELDS` is pre-resolved
   * through `sql` so its raw text inlines rather than being parametrized. An
   * absent optional condition splices in as an empty fragment.
   */
  async findByWorkspaceForViewer(
    db: Querier,
    workspaceId: string,
    userId: string,
    options?: {
      status?: ConversationStatus
      lens?: BoardLens
      /** Root-stream scope: only conversations under these streams (see {@link boardScopeCondSql}). */
      scopeStreamIds?: string[]
      /** Root-stream TYPE scope: only conversations whose root is one of these types. */
      scopeStreamTypes?: string[]
      /** Stream veto: drop conversations whose anchor or root is named (see {@link boardScopeExcludeCondSql}). */
      excludeStreamIds?: string[]
      /** Root-stream TYPE veto: drop conversations whose root is one of these types. */
      excludeStreamTypes?: string[]
      /** Label scope: only conversations whose anchor/root carries one of the viewer's labels. */
      scopeLabelIds?: string[]
      /** Label veto: drop conversations whose anchor/root carries one of the viewer's labels. */
      excludeLabelIds?: string[]
      /** Include conversations under archived streams; defaults to hiding them. */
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
    // An aside never lists: its own conversation stays off the board — the
    // anchor row on the host's card is its trace — so the veto always names it.
    const typeExcludeCond = boardTypeExcludeCondSql([...(options?.excludeStreamTypes ?? []), StreamTypes.ASIDE])
    const labelCond = boardLabelCondSql(userId, options?.scopeLabelIds)
    const labelExcludeCond = boardLabelExcludeCondSql(userId, options?.excludeLabelIds)
    const hiddenCond = boardHiddenExcludeSql(userId)
    const archivedCond = boardArchivedExcludeSql(options?.showArchived ?? false)
    // Mute is skipped when the viewer named explicit streams via `?in=`.
    const mutedCond = boardMutedExcludeSql(userId, !options?.scopeStreamIds?.length)
    // Keyset on `date_trunc('milliseconds', last_activity_at)` — NOT the raw
    // column — because the cursor is minted from a JS Date (ms precision) while
    // timestamptz stores microseconds. Comparing the raw µs value against an
    // ms-truncated cursor would skip any row whose activity falls in the same
    // millisecond as the boundary row but with smaller µs. Truncating both sides
    // to ms makes the order total at the cursor's own granularity (id breaks ms
    // ties), so no row is skipped or repeated across pages.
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

  /**
   * Feed variant for callers whose access is an explicit set of readable ROOT
   * streams rather than a user id (the public API's bot keys: public streams +
   * channel grants). A conversation qualifies when its anchor's effective root
   * (`COALESCE(root_stream_id, id)`, INV-62) is in the set. Conversations
   * anchored in an archived stream (or sealed under an archived ancestor) are
   * hidden unless `showArchived`, by the same rule as
   * {@link findByWorkspaceForViewer}, which also owns the cursor-truncation
   * comment for the shared keyset order.
   */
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
          JOIN streams eff_root ON eff_root.id = COALESCE(eff_s.root_stream_id, eff_s.id)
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
