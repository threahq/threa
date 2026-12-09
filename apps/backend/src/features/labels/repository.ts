import type { Querier } from "../../db"
import { sql } from "../../db"
import { type Label, type LabelAssignment, type LabelableResourceType, type LabelActorType } from "@threahq/types"

interface LabelRow {
  id: string
  workspace_id: string
  creator_actor_type: string
  creator_user_id: string
  name: string
  slug: string
  color: string
  emoji: string | null
  description: string | null
  created_at: Date
  updated_at: Date
  archived_at: Date | null
}

const LABEL_COLUMNS =
  "id, workspace_id, creator_actor_type, creator_user_id, name, slug, color, emoji, description, created_at, updated_at, archived_at"

function mapRow(row: LabelRow): Label {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    creatorActorType: row.creator_actor_type as LabelActorType,
    creatorUserId: row.creator_user_id,
    name: row.name,
    slug: row.slug,
    color: row.color,
    emoji: row.emoji,
    description: row.description,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    archivedAt: row.archived_at ? row.archived_at.toISOString() : null,
  }
}

export interface InsertLabelParams {
  id: string
  workspaceId: string
  creatorActorType: LabelActorType
  creatorUserId: string
  name: string
  slug: string
  color: string
  emoji: string | null
  description: string | null
}

export interface UpsertLabelByNameParams extends InsertLabelParams {
  overwriteColor: boolean
  overwriteEmoji: boolean
  overwriteDescription: boolean
}

export interface UpsertLabelByNameResult {
  label: Label
  inserted: boolean
}

export interface UpdateLabelParams {
  name?: string
  slug?: string
  color?: string
  emoji?: string | null
  description?: string | null
}

export const LabelRepository = {
  async insert(db: Querier, params: InsertLabelParams): Promise<Label> {
    const result = await db.query<LabelRow>(sql`
      INSERT INTO labels (
        id, workspace_id, creator_actor_type, creator_user_id, name, slug, color, emoji, description
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.creatorActorType},
        ${params.creatorUserId},
        ${params.name},
        ${params.slug},
        ${params.color},
        ${params.emoji},
        ${params.description}
      )
      RETURNING ${sql.raw(LABEL_COLUMNS)}
    `)
    return mapRow(result.rows[0]!)
  },

  async upsertByName(db: Querier, params: UpsertLabelByNameParams): Promise<UpsertLabelByNameResult> {
    const result = await db.query<LabelRow & { inserted: boolean }>(sql`
      INSERT INTO labels (
        id, workspace_id, creator_actor_type, creator_user_id, name, slug, color, emoji, description
      )
      VALUES (
        ${params.id},
        ${params.workspaceId},
        ${params.creatorActorType},
        ${params.creatorUserId},
        ${params.name},
        ${params.slug},
        ${params.color},
        ${params.emoji},
        ${params.description}
      )
      ON CONFLICT (workspace_id, creator_user_id, slug) WHERE archived_at IS NULL
      DO UPDATE SET
        -- name is the label's identity (its slug derives from it), so a
        -- slug-equivalent caller addressing an existing label must not silently
        -- rename it: only appearance fields the caller explicitly set change, and
        -- updated_at advances only when one actually does. Renames go through
        -- updateLabel by id.
        color = CASE WHEN ${params.overwriteColor} THEN EXCLUDED.color ELSE labels.color END,
        emoji = CASE WHEN ${params.overwriteEmoji} THEN EXCLUDED.emoji ELSE labels.emoji END,
        description = CASE WHEN ${params.overwriteDescription} THEN EXCLUDED.description ELSE labels.description END,
        updated_at = CASE
          WHEN ${params.overwriteColor} OR ${params.overwriteEmoji} OR ${params.overwriteDescription}
          THEN NOW() ELSE labels.updated_at END
      RETURNING ${sql.raw(LABEL_COLUMNS)}, (xmax = 0) AS inserted
    `)
    const row = result.rows[0]!
    return { label: mapRow(row), inserted: row.inserted }
  },

  async findById(db: Querier, workspaceId: string, labelId: string): Promise<Label | null> {
    const result = await db.query<LabelRow>(sql`
      SELECT ${sql.raw(LABEL_COLUMNS)}
      FROM labels
      WHERE id = ${labelId} AND workspace_id = ${workspaceId}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async findByOwnerSlug(db: Querier, workspaceId: string, ownerId: string, slug: string): Promise<Label | null> {
    const result = await db.query<LabelRow>(sql`
      SELECT ${sql.raw(LABEL_COLUMNS)}
      FROM labels
      WHERE workspace_id = ${workspaceId}
        AND creator_user_id = ${ownerId}
        AND slug = ${slug}
        AND archived_at IS NULL
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async listForActor(db: Querier, workspaceId: string, actorId: string): Promise<Label[]> {
    const result = await db.query<LabelRow>(sql`
      SELECT ${sql.raw(LABEL_COLUMNS)}
      FROM labels
      WHERE workspace_id = ${workspaceId}
        AND creator_user_id = ${actorId}
        AND archived_at IS NULL
      ORDER BY created_at DESC
    `)
    return result.rows.map(mapRow)
  },

  async slugExists(
    db: Querier,
    workspaceId: string,
    ownerId: string,
    slug: string,
    excludeLabelId?: string
  ): Promise<boolean> {
    const result = await db.query<{ exists: boolean }>(sql`
      SELECT 1 AS exists
      FROM labels
      WHERE workspace_id = ${workspaceId}
        AND creator_user_id = ${ownerId}
        AND archived_at IS NULL
        AND slug = ${slug}
        AND (${excludeLabelId ?? null}::text IS NULL OR id <> ${excludeLabelId ?? null})
      LIMIT 1
    `)
    return result.rows.length > 0
  },

  async update(db: Querier, workspaceId: string, labelId: string, params: UpdateLabelParams): Promise<Label | null> {
    const result = await db.query<LabelRow>(sql`
      UPDATE labels SET
        name = COALESCE(${params.name ?? null}, name),
        slug = COALESCE(${params.slug ?? null}, slug),
        color = COALESCE(${params.color ?? null}, color),
        emoji = CASE WHEN ${params.emoji !== undefined} THEN ${params.emoji ?? null} ELSE emoji END,
        description = CASE WHEN ${params.description !== undefined} THEN ${params.description ?? null} ELSE description END,
        updated_at = NOW()
      WHERE id = ${labelId}
        AND workspace_id = ${workspaceId}
        AND archived_at IS NULL
      RETURNING ${sql.raw(LABEL_COLUMNS)}
    `)
    return result.rows[0] ? mapRow(result.rows[0]) : null
  },

  async archive(db: Querier, workspaceId: string, labelId: string): Promise<boolean> {
    const result = await db.query(sql`
      UPDATE labels SET
        archived_at = NOW(),
        updated_at = NOW()
      WHERE id = ${labelId}
        AND workspace_id = ${workspaceId}
        AND archived_at IS NULL
    `)
    return (result.rowCount ?? 0) > 0
  },
}

interface LabelAssignmentRow {
  label_id: string
  resource_type: string
  resource_id: string
  actor_type: string
  user_id: string
  workspace_id: string
  assigned_at: Date
}

function mapAssignmentRow(row: LabelAssignmentRow): LabelAssignment {
  return {
    labelId: row.label_id,
    resourceType: row.resource_type as LabelableResourceType,
    resourceId: row.resource_id,
    actorType: row.actor_type as LabelActorType,
    userId: row.user_id,
    workspaceId: row.workspace_id,
    assignedAt: row.assigned_at.toISOString(),
  }
}

const ASSIGNMENT_COLUMNS = "label_id, resource_type, resource_id, actor_type, user_id, workspace_id, assigned_at"

export interface AssignmentKey {
  workspaceId: string
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
  userId: string
}

export interface InsertAssignmentParams extends AssignmentKey {
  actorType: LabelActorType
}

export const LabelAssignmentRepository = {
  async assign(db: Querier, params: InsertAssignmentParams): Promise<LabelAssignment> {
    const result = await db.query<LabelAssignmentRow>(sql`
      INSERT INTO label_assignments (label_id, resource_type, resource_id, actor_type, user_id, workspace_id)
      VALUES (
        ${params.labelId},
        ${params.resourceType},
        ${params.resourceId},
        ${params.actorType},
        ${params.userId},
        ${params.workspaceId}
      )
      ON CONFLICT (workspace_id, resource_type, resource_id, label_id, user_id) DO UPDATE
        SET assigned_at = label_assignments.assigned_at, actor_type = EXCLUDED.actor_type
      RETURNING ${sql.raw(ASSIGNMENT_COLUMNS)}
    `)
    return mapAssignmentRow(result.rows[0]!)
  },

  async unassign(db: Querier, params: AssignmentKey): Promise<boolean> {
    const result = await db.query(sql`
      DELETE FROM label_assignments
      WHERE workspace_id = ${params.workspaceId}
        AND resource_type = ${params.resourceType}
        AND resource_id = ${params.resourceId}
        AND label_id = ${params.labelId}
        AND user_id = ${params.userId}
    `)
    return (result.rowCount ?? 0) > 0
  },

  async listForActor(db: Querier, workspaceId: string, actorId: string): Promise<LabelAssignment[]> {
    const result = await db.query<LabelAssignmentRow>(sql`
      SELECT ${sql.raw(
        ASSIGNMENT_COLUMNS.split(", ")
          .map((c) => `a.${c}`)
          .join(", ")
      )}
      FROM label_assignments a
      JOIN labels l ON l.id = a.label_id AND l.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${workspaceId}
        AND a.user_id = ${actorId}
        AND l.archived_at IS NULL
    `)
    return result.rows.map(mapAssignmentRow)
  },

  async listForLabelAndResourceType(
    db: Querier,
    params: { workspaceId: string; actorId: string; labelId: string; resourceType: LabelableResourceType }
  ): Promise<LabelAssignment[]> {
    const result = await db.query<LabelAssignmentRow>(sql`
      SELECT ${sql.raw(
        ASSIGNMENT_COLUMNS.split(", ")
          .map((c) => `a.${c}`)
          .join(", ")
      )}
      FROM label_assignments a
      JOIN labels l ON l.id = a.label_id AND l.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${params.workspaceId}
        AND a.user_id = ${params.actorId}
        AND a.label_id = ${params.labelId}
        AND a.resource_type = ${params.resourceType}
        AND l.archived_at IS NULL
      ORDER BY a.assigned_at DESC
    `)
    return result.rows.map(mapAssignmentRow)
  },

  async copyForResource(
    db: Querier,
    params: {
      workspaceId: string
      from: { resourceType: LabelableResourceType; resourceId: string }
      to: { resourceType: LabelableResourceType; resourceId: string }
    }
  ): Promise<LabelAssignment[]> {
    const result = await db.query<LabelAssignmentRow>(sql`
      INSERT INTO label_assignments (label_id, resource_type, resource_id, actor_type, user_id, workspace_id)
      SELECT a.label_id, ${params.to.resourceType}, ${params.to.resourceId}, a.actor_type, a.user_id, a.workspace_id
      FROM label_assignments a
      JOIN labels l ON l.id = a.label_id AND l.workspace_id = a.workspace_id
      WHERE a.workspace_id = ${params.workspaceId}
        AND a.resource_type = ${params.from.resourceType}
        AND a.resource_id = ${params.from.resourceId}
        AND l.archived_at IS NULL
      FOR SHARE OF l
      ON CONFLICT (workspace_id, resource_type, resource_id, label_id, user_id) DO NOTHING
      RETURNING ${sql.raw(ASSIGNMENT_COLUMNS)}
    `)
    return result.rows.map(mapAssignmentRow)
  },

  async deleteAllForLabel(db: Querier, workspaceId: string, labelId: string): Promise<void> {
    await db.query(sql`
      DELETE FROM label_assignments
      WHERE workspace_id = ${workspaceId} AND label_id = ${labelId}
    `)
  },
}
