import type { JSONContent } from "@threahq/types"
import { collectUnresolvedChannelLinkSlugs, collectUnresolvedMentionSlugs } from "@threahq/prosemirror"
import { sql } from "../../db"
import { chunkIds, registerBackfill, type BackfillContext } from "@threahq/backend-common"
import { deriveContentMarkdown } from "../messaging"
import { applyMentionResolution, buildMentionResolutionMaps, type MentionResolutionMaps } from "./resolution"

export const MENTION_BACKFILL_NAME = "mention-actor-refs"

type BackfillTable = "messages" | "message_versions" | "scheduled_messages" | "drafts"

interface MentionBackfillChunk {
  table: BackfillTable
  ids: string[]
}

interface ContentRow {
  id: string
  content_json: JSONContent
}

function listIdsQuery(table: BackfillTable, workspaceId: string) {
  switch (table) {
    case "messages":
      return sql`
        SELECT id FROM messages
        WHERE workspace_id = ${workspaceId} AND content_json IS NOT NULL AND e2e_version IS NULL
        ORDER BY id
      `
    case "message_versions":
      return sql`
        SELECT v.id FROM message_versions v
        JOIN messages m ON m.id = v.message_id AND m.workspace_id = v.workspace_id
        WHERE v.workspace_id = ${workspaceId} AND m.e2e_version IS NULL AND v.content_json IS NOT NULL
        ORDER BY v.id
      `
    case "scheduled_messages":
      return sql`
        SELECT id FROM scheduled_messages
        WHERE workspace_id = ${workspaceId} AND content_json IS NOT NULL
        ORDER BY id
      `
    case "drafts":
      return sql`
        SELECT id FROM drafts
        WHERE workspace_id = ${workspaceId} AND content_json IS NOT NULL
        ORDER BY id
      `
  }
}

function selectRowsQuery(table: BackfillTable, workspaceId: string, ids: string[]) {
  if (table === "message_versions") {
    return sql`
      SELECT v.id, v.content_json FROM message_versions v
      JOIN messages m ON m.id = v.message_id AND m.workspace_id = v.workspace_id
      WHERE v.workspace_id = ${workspaceId} AND v.id = ANY(${ids}) AND v.content_json IS NOT NULL
    `
  }
  if (table === "messages") {
    return sql`
      SELECT id, content_json FROM messages
      WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}) AND content_json IS NOT NULL
    `
  }
  return sql`
    -- threa:cross-workspace hidden -- table is a BackfillTable; pinned by workspace_id below
    SELECT id, content_json FROM ${sql.raw(table)}
    WHERE workspace_id = ${workspaceId} AND id = ANY(${ids}) AND content_json IS NOT NULL
  `
}

export function resolveContentRows(
  rows: ContentRow[],
  maps: MentionResolutionMaps
): Array<{ id: string; contentJson: JSONContent; contentMarkdown: string }> {
  const updates: Array<{ id: string; contentJson: JSONContent; contentMarkdown: string }> = []
  for (const row of rows) {
    const { contentJson, changed } = applyMentionResolution(row.content_json, maps)
    if (changed) updates.push({ id: row.id, contentJson, contentMarkdown: deriveContentMarkdown(contentJson) })
  }
  return updates
}

async function plan(ctx: BackfillContext, workspaceId: string): Promise<MentionBackfillChunk[]> {
  const tables: BackfillTable[] = ["messages", "message_versions", "scheduled_messages", "drafts"]
  const chunks: MentionBackfillChunk[] = []
  for (const table of tables) {
    const result = await ctx.pool.query<{ id: string }>(listIdsQuery(table, workspaceId))
    const ids = result.rows.map((r) => r.id)
    for (const slice of chunkIds(ids)) {
      chunks.push({ table, ids: slice })
    }
  }
  return chunks
}

async function processChunk(
  ctx: BackfillContext,
  workspaceId: string,
  chunk: MentionBackfillChunk
): Promise<{ processed: number }> {
  const { table, ids } = chunk
  if (ids.length === 0) return { processed: 0 }

  const result = await ctx.pool.query<ContentRow>(selectRowsQuery(table, workspaceId, ids))
  const rows = result.rows
  if (rows.length === 0) return { processed: 0 }

  const mentionSlugs = new Set<string>()
  const channelSlugs = new Set<string>()
  for (const row of rows) {
    for (const slug of collectUnresolvedMentionSlugs(row.content_json)) mentionSlugs.add(slug)
    for (const slug of collectUnresolvedChannelLinkSlugs(row.content_json)) channelSlugs.add(slug)
  }

  const maps = await buildMentionResolutionMaps(
    ctx.pool,
    workspaceId,
    { mentionSlugs: [...mentionSlugs], channelSlugs: [...channelSlugs] },
    { kind: "workspace" }
  )

  const updates = resolveContentRows(rows, maps)
  if (updates.length > 0) {
    const updateIds = updates.map((u) => u.id)
    const updateJson = updates.map((u) => JSON.stringify(u.contentJson))
    const updateMarkdown = updates.map((u) => u.contentMarkdown)
    await ctx.pool.query(sql`
      -- threa:cross-workspace hidden -- table is a BackfillTable; pinned by workspace_id below
      UPDATE ${sql.raw(table)} AS t
      SET content_json = data.content_json::jsonb, content_markdown = data.content_markdown
      FROM unnest(${updateIds}::text[], ${updateJson}::text[], ${updateMarkdown}::text[])
        AS data(id, content_json, content_markdown)
      WHERE t.workspace_id = ${workspaceId} AND t.id = data.id
    `)
  }

  return { processed: updates.length }
}

export function registerMentionBackfill(): void {
  registerBackfill<MentionBackfillChunk>({ name: MENTION_BACKFILL_NAME, plan, processChunk })
}
