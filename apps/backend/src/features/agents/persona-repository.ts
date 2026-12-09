import type {
  TonePreset,
  BrevityPreset,
  PersonaConfigPatch,
  PersonaConfigStatus,
  PersonaCustomConfig,
  PersonaManagedBy,
} from "@threahq/types"
import { PERSONA_MANAGED_BY, personaConfigPatchSchema, personaConfigStatusSchema } from "@threahq/types"
import { z } from "zod"
import type { Querier } from "../../db"
import { sql } from "../../db"
import { personaId as generatePersonaId } from "../../lib/id"
import { AgentConfigOverrideRepository } from "./agent-config-override-repository"
import {
  ARIADNE_AGENT_ID,
  applyBuiltInAgentPatch,
  getBuiltInAgentConfig,
  getVisibleBuiltInAgentConfig,
  listVisibleBuiltInAgentConfigs,
  type BuiltInAgentConfig,
} from "./built-in-agents"
import { stripDraftTestExcludedTools } from "./config"

export type EditablePersona = { kind: "builtin"; base: BuiltInAgentConfig } | { kind: "custom"; row: Persona }

interface PersonaRow {
  id: string
  workspace_id: string | null
  slug: string
  name: string
  description: string | null
  avatar_emoji: string | null
  system_prompt: string | null
  model: string
  escalation_model: string | null
  temperature: number | null
  max_tokens: number | null
  enabled_tools: string[] | null
  tone_prompt: string | null
  brevity_prompt: string | null
  avatar_url: string | null
  managed_by: string
  owner_user_id: string | null
  status: string
  created_at: Date
  updated_at: Date
}

export interface Persona {
  id: string
  workspaceId: string | null
  slug: string
  name: string
  description: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  systemPrompt: string | null
  model: string
  escalationModel: string | null
  temperature: number | null
  maxTokens: number | null
  enabledTools: string[] | null
  tonePreset: TonePreset | null
  brevityPreset: BrevityPreset | null
  tonePrompt: string | null
  brevityPrompt: string | null
  managedBy: PersonaManagedBy
  ownerUserId: string | null
  status: PersonaConfigStatus
  createdAt: Date
  updatedAt: Date
}

const personaManagedBySchema = z.enum(PERSONA_MANAGED_BY)

function mapRowToPersona(row: PersonaRow): Persona {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    avatarEmoji: row.avatar_emoji,
    avatarUrl: row.avatar_url,
    systemPrompt: row.system_prompt,
    model: row.model,
    escalationModel: row.escalation_model,
    temperature: row.temperature === null ? null : Number(row.temperature),
    maxTokens: row.max_tokens,
    enabledTools: row.enabled_tools,
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: row.tone_prompt,
    brevityPrompt: row.brevity_prompt,
    managedBy: personaManagedBySchema.parse(row.managed_by),
    ownerUserId: row.owner_user_id,
    status: personaConfigStatusSchema.parse(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export const BUILT_IN_AGENT_CONFIG_TIMESTAMP = new Date("2026-04-25T00:00:00.000Z")

function slugPrecedence(row: PersonaRow): number {
  if (row.workspace_id === null) return 2
  if (row.managed_by === "user") return -1
  return 0
}

function mapBuiltInToPersona(agent: BuiltInAgentConfig): Persona {
  return {
    id: agent.id,
    workspaceId: agent.workspaceId,
    slug: agent.slug,
    name: agent.name,
    description: agent.description,
    avatarEmoji: agent.avatarEmoji,
    avatarUrl: agent.avatarUrl,
    systemPrompt: agent.systemPrompt,
    model: agent.model,
    escalationModel: agent.escalationModel,
    temperature: agent.temperature,
    maxTokens: agent.maxTokens,
    enabledTools: agent.enabledTools,
    tonePreset: agent.tonePreset,
    brevityPreset: agent.brevityPreset,
    tonePrompt: agent.tonePrompt,
    brevityPrompt: agent.brevityPrompt,
    managedBy: agent.managedBy,
    ownerUserId: null,
    status: agent.status,
    createdAt: BUILT_IN_AGENT_CONFIG_TIMESTAMP,
    updatedAt: BUILT_IN_AGENT_CONFIG_TIMESTAMP,
  }
}

async function resolveBuiltInPersona(
  db: Querier,
  agentId: string,
  workspaceId?: string | null
): Promise<Persona | null> {
  const base = getBuiltInAgentConfig(agentId)
  if (!base) return null

  if (!workspaceId) return mapBuiltInToPersona(base)

  const override = await AgentConfigOverrideRepository.findActiveByWorkspaceAndAgent(db, workspaceId, agentId)
  const resolved = override ? applyBuiltInAgentPatch(base, override.patch, { workspaceId, agentId }) : base
  return mapBuiltInToPersona(resolved)
}

function resolveBuiltInPersonaWithOverrides(
  base: BuiltInAgentConfig,
  overridesByAgentId: Map<string, unknown>,
  workspaceId: string
): Persona {
  const patch = overridesByAgentId.get(base.id)
  const resolved = patch ? applyBuiltInAgentPatch(base, patch, { workspaceId, agentId: base.id }) : base
  return mapBuiltInToPersona(resolved)
}

export function resolveDraftTestPersona(
  draft: { workspaceId: string; agentId: string; patch: unknown } | null,
  personaId: string,
  workspaceId: string,
  customBase: Persona | null = null
): Persona | null {
  if (!draft || draft.workspaceId !== workspaceId || draft.agentId !== personaId) return null

  const base = getVisibleBuiltInAgentConfig(personaId)
  if (base) {
    let resolved: BuiltInAgentConfig
    try {
      resolved = applyBuiltInAgentPatch(base, draft.patch, { workspaceId, agentId: personaId })
    } catch {
      return null
    }
    const persona = mapBuiltInToPersona(resolved)
    return { ...persona, enabledTools: stripDraftTestExcludedTools(persona.enabledTools) }
  }

  if (!customBase || customBase.managedBy !== "workspace" || customBase.workspaceId !== workspaceId) return null
  let parsed: PersonaConfigPatch
  try {
    parsed = personaConfigPatchSchema.parse(draft.patch)
  } catch {
    return null
  }
  const { tonePreset: _tonePreset, brevityPreset: _brevityPreset, ...customFields } = parsed
  const merged: Persona = { ...customBase, ...customFields }
  return { ...merged, enabledTools: stripDraftTestExcludedTools(merged.enabledTools) }
}

const SELECT_FIELDS = `
  id, workspace_id, slug, name, description, avatar_emoji,
  system_prompt, model, escalation_model, temperature, max_tokens, enabled_tools,
  tone_prompt, brevity_prompt, avatar_url,
  managed_by, owner_user_id, status, created_at, updated_at
`

export const PersonaRepository = {
  async findById(db: Querier, workspaceId: string, id: string): Promise<Persona | null> {
    const builtIn = await resolveBuiltInPersona(db, id, workspaceId)
    if (builtIn) return builtIn

    const result = await db.query<PersonaRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM personas
      WHERE id = ${id}
        AND (workspace_id = ${workspaceId} OR workspace_id IS NULL)
    `)
    return result.rows[0] ? mapRowToPersona(result.rows[0]) : null
  },

  async findByIds(db: Querier, workspaceId: string, ids: string[]): Promise<Persona[]> {
    if (ids.length === 0) return []

    const builtInConfigs = ids.map(getBuiltInAgentConfig).filter((agent): agent is BuiltInAgentConfig => agent !== null)
    const dbIds = ids.filter((id) => !getBuiltInAgentConfig(id))
    let builtIns: Persona[] = []

    if (builtInConfigs.length > 0) {
      const overrides = await AgentConfigOverrideRepository.listActiveByWorkspace(db, workspaceId)
      const overridesByAgentId = new Map(overrides.map((override) => [override.agentId, override.patch]))
      builtIns = builtInConfigs.map((agent) =>
        resolveBuiltInPersonaWithOverrides(agent, overridesByAgentId, workspaceId)
      )
    }

    if (dbIds.length === 0) return builtIns

    const result = await db.query<PersonaRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM personas
      WHERE id = ANY(${dbIds})
        AND (workspace_id = ${workspaceId} OR workspace_id IS NULL)
    `)
    return [...builtIns, ...result.rows.map(mapRowToPersona)]
  },

  async findBySlug(
    db: Querier,
    slug: string,
    workspaceId?: string | null,
    viewerUserId?: string
  ): Promise<Persona | null> {
    const builtInBySlug = listVisibleBuiltInAgentConfigs().find((agent) => agent.slug === slug)

    if (workspaceId === null || workspaceId === undefined) {
      if (builtInBySlug) {
        return resolveBuiltInPersona(db, builtInBySlug.id)
      }

      const result = await db.query<PersonaRow>(
        sql`
          SELECT ${sql.raw(SELECT_FIELDS)}
          FROM personas
          WHERE slug = ${slug} AND workspace_id IS NULL
        `
      )
      return result.rows[0] ? mapRowToPersona(result.rows[0]) : null
    }

    const workspaceResult = await db.query<PersonaRow>(
      viewerUserId
        ? sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE slug = ${slug} AND workspace_id = ${workspaceId}
              AND status = 'active'
              AND (managed_by <> 'user' OR owner_user_id = ${viewerUserId})
            ORDER BY (managed_by = 'user') DESC
            LIMIT 1
          `
        : sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE slug = ${slug} AND workspace_id = ${workspaceId}
              AND status = 'active'
              AND managed_by <> 'user'
            LIMIT 1
          `
    )
    if (workspaceResult.rows[0]) return mapRowToPersona(workspaceResult.rows[0])

    if (builtInBySlug) {
      return resolveBuiltInPersona(db, builtInBySlug.id, workspaceId)
    }

    const systemResult = await db.query<PersonaRow>(
      sql`
        SELECT ${sql.raw(SELECT_FIELDS)}
        FROM personas
        WHERE slug = ${slug} AND workspace_id IS NULL
          AND status = 'active'
        LIMIT 1
      `
    )
    return systemResult.rows[0] ? mapRowToPersona(systemResult.rows[0]) : null
  },

  async findBySlugs(
    db: Querier,
    slugs: string[],
    workspaceId?: string | null,
    viewerUserId?: string
  ): Promise<Persona[]> {
    if (slugs.length === 0) return []

    const lowered = slugs.map((slug) => slug.toLowerCase())
    const want = new Set(lowered)
    const bySlug = new Map<string, Persona>()
    const resolvedPrecedence = new Map<string, number>()

    const consider = (persona: Persona, precedence: number): void => {
      const key = persona.slug.toLowerCase()
      if (!want.has(key)) return
      const existing = resolvedPrecedence.get(key)
      if (existing === undefined || precedence < existing) {
        bySlug.set(key, persona)
        resolvedPrecedence.set(key, precedence)
      }
    }

    if (workspaceId === null || workspaceId === undefined) {
      const builtIns = listVisibleBuiltInAgentConfigs().map(mapBuiltInToPersona)
      for (const persona of builtIns) consider(persona, 1)

      const result = await db.query<PersonaRow>(
        sql`
          SELECT ${sql.raw(SELECT_FIELDS)}
          FROM personas
          WHERE LOWER(slug) = ANY(${lowered}) AND workspace_id IS NULL
        `
      )
      for (const row of result.rows) consider(mapRowToPersona(row), 2)
      return [...bySlug.values()]
    }

    const overrides = await AgentConfigOverrideRepository.listActiveByWorkspace(db, workspaceId)
    const overridesByAgentId = new Map(overrides.map((override) => [override.agentId, override.patch]))
    const builtIns = listVisibleBuiltInAgentConfigs()
      .map((agent) => resolveBuiltInPersonaWithOverrides(agent, overridesByAgentId, workspaceId))
      .filter((persona) => persona.status === "active")
    for (const persona of builtIns) consider(persona, 1)

    const result = await db.query<PersonaRow>(
      viewerUserId
        ? sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE LOWER(slug) = ANY(${lowered})
              AND (workspace_id = ${workspaceId} OR workspace_id IS NULL)
              AND status = 'active'
              AND (managed_by <> 'user' OR owner_user_id = ${viewerUserId})
          `
        : sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE LOWER(slug) = ANY(${lowered})
              AND (workspace_id = ${workspaceId} OR workspace_id IS NULL)
              AND status = 'active'
              AND managed_by <> 'user'
          `
    )
    for (const row of result.rows) {
      consider(mapRowToPersona(row), slugPrecedence(row))
    }
    return [...bySlug.values()]
  },

  async getSystemDefault(db: Querier, workspaceId?: string | null): Promise<Persona | null> {
    const persona = await resolveBuiltInPersona(db, ARIADNE_AGENT_ID, workspaceId)
    return persona?.status === "active" ? persona : null
  },

  async listForWorkspace(db: Querier, workspaceId: string, viewerUserId: string): Promise<Persona[]> {
    const overrides = await AgentConfigOverrideRepository.listActiveByWorkspace(db, workspaceId)
    const overridesByAgentId = new Map(overrides.map((override) => [override.agentId, override.patch]))
    const builtIns = listVisibleBuiltInAgentConfigs()
      .map((agent) => resolveBuiltInPersonaWithOverrides(agent, overridesByAgentId, workspaceId))
      .filter((persona) => persona.status === "active")

    const result = await db.query<PersonaRow>(
      sql`
        SELECT ${sql.raw(SELECT_FIELDS)}
        FROM personas
        WHERE workspace_id = ${workspaceId}
          AND status = 'active'
          AND (managed_by <> 'user' OR owner_user_id = ${viewerUserId})
        ORDER BY managed_by ASC, name ASC
      `
    )
    return [...builtIns, ...result.rows.map(mapRowToPersona)]
  },

  async findWorkspacePersona(
    db: Querier,
    workspaceId: string,
    personaId: string,
    viewer?: { userId: string }
  ): Promise<Persona | null> {
    const result = await db.query<PersonaRow>(
      viewer
        ? sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND (managed_by = 'workspace' OR (managed_by = 'user' AND owner_user_id = ${viewer.userId}))
          `
        : sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND managed_by = 'workspace'
          `
    )
    return result.rows[0] ? mapRowToPersona(result.rows[0]) : null
  },

  async listActiveCustoms(db: Querier, workspaceId: string): Promise<Persona[]> {
    const result = await db.query<PersonaRow>(sql`
      SELECT ${sql.raw(SELECT_FIELDS)}
      FROM personas
      WHERE workspace_id = ${workspaceId}
        AND managed_by = 'workspace'
        AND status = 'active'
      ORDER BY name ASC
    `)
    return result.rows.map(mapRowToPersona)
  },

  async listArchivedCustoms(
    db: Querier,
    workspaceId: string,
    opts: { includeWorkspace: boolean; ownerUserId?: string }
  ): Promise<Persona[]> {
    const { includeWorkspace, ownerUserId } = opts
    if (!includeWorkspace && !ownerUserId) return []

    let result
    if (includeWorkspace && ownerUserId) {
      result = await db.query<PersonaRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)}
        FROM personas
        WHERE workspace_id = ${workspaceId}
          AND status = 'archived'
          AND (managed_by = 'workspace' OR (managed_by = 'user' AND owner_user_id = ${ownerUserId}))
        ORDER BY name ASC
      `)
    } else if (includeWorkspace) {
      result = await db.query<PersonaRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)}
        FROM personas
        WHERE workspace_id = ${workspaceId}
          AND managed_by = 'workspace'
          AND status = 'archived'
        ORDER BY name ASC
      `)
    } else {
      result = await db.query<PersonaRow>(sql`
        SELECT ${sql.raw(SELECT_FIELDS)}
        FROM personas
        WHERE workspace_id = ${workspaceId}
          AND managed_by = 'user'
          AND owner_user_id = ${ownerUserId}
          AND status = 'archived'
        ORDER BY name ASC
      `)
    }
    return result.rows.map(mapRowToPersona)
  },

  async resolveEditable(
    db: Querier,
    workspaceId: string,
    personaId: string,
    viewer?: { userId: string }
  ): Promise<EditablePersona | null> {
    const base = getVisibleBuiltInAgentConfig(personaId)
    if (base) return { kind: "builtin", base }
    const row = await this.findWorkspacePersona(db, workspaceId, personaId, viewer)
    return row ? { kind: "custom", row } : null
  },

  async insertWorkspacePersona(
    db: Querier,
    params: { workspaceId: string; slug: string; config: PersonaCustomConfig; ownerUserId?: string }
  ): Promise<Persona> {
    const { workspaceId, slug, config, ownerUserId } = params
    const managedBy = ownerUserId ? "user" : "workspace"
    const result = await db.query<PersonaRow>(sql`
      INSERT INTO personas (
        id, workspace_id, slug, name, description, avatar_emoji,
        system_prompt, model, escalation_model, temperature, max_tokens, enabled_tools,
        tone_prompt, brevity_prompt, managed_by, owner_user_id, status
      ) VALUES (
        ${generatePersonaId()}, ${workspaceId}, ${slug}, ${config.name}, ${config.description}, ${config.avatarEmoji},
        ${config.systemPrompt}, ${config.model}, ${config.escalationModel}, ${config.temperature}, ${config.maxTokens}, ${config.enabledTools}::text[],
        ${config.tonePrompt}, ${config.brevityPrompt}, ${managedBy}, ${ownerUserId ?? null}, 'active'
      )
      RETURNING ${sql.raw(SELECT_FIELDS)}
    `)
    return mapRowToPersona(result.rows[0]!)
  },

  async updateWorkspacePersona(
    db: Querier,
    params: {
      workspaceId: string
      personaId: string
      expectedUpdatedAt: string | null
      config: PersonaCustomConfig
      viewer?: { userId: string }
    }
  ): Promise<UpdateWorkspacePersonaResult> {
    const { workspaceId, personaId, expectedUpdatedAt, config, viewer } = params

    const existing = await db.query<PersonaRow>(
      viewer
        ? sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND (managed_by = 'workspace' OR (managed_by = 'user' AND owner_user_id = ${viewer.userId}))
            FOR UPDATE
          `
        : sql`
            SELECT ${sql.raw(SELECT_FIELDS)}
            FROM personas
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND managed_by = 'workspace'
            FOR UPDATE
          `
    )
    const current = existing.rows[0]
    if (!current) return { outcome: "conflict", current: null }

    const currentUpdatedAt = current.updated_at.toISOString()
    if (expectedUpdatedAt !== currentUpdatedAt) {
      return { outcome: "conflict", current: mapRowToPersona(current) }
    }

    const updated = await db.query<PersonaRow>(
      viewer
        ? sql`
            UPDATE personas SET
              name = ${config.name},
              description = ${config.description},
              avatar_emoji = ${config.avatarEmoji},
              system_prompt = ${config.systemPrompt},
              model = ${config.model},
              escalation_model = ${config.escalationModel},
              temperature = ${config.temperature},
              max_tokens = ${config.maxTokens},
              enabled_tools = ${config.enabledTools}::text[],
              tone_prompt = ${config.tonePrompt},
              brevity_prompt = ${config.brevityPrompt}
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND (managed_by = 'workspace' OR (managed_by = 'user' AND owner_user_id = ${viewer.userId}))
            RETURNING ${sql.raw(SELECT_FIELDS)}
          `
        : sql`
            UPDATE personas SET
              name = ${config.name},
              description = ${config.description},
              avatar_emoji = ${config.avatarEmoji},
              system_prompt = ${config.systemPrompt},
              model = ${config.model},
              escalation_model = ${config.escalationModel},
              temperature = ${config.temperature},
              max_tokens = ${config.maxTokens},
              enabled_tools = ${config.enabledTools}::text[],
              tone_prompt = ${config.tonePrompt},
              brevity_prompt = ${config.brevityPrompt}
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND managed_by = 'workspace'
            RETURNING ${sql.raw(SELECT_FIELDS)}
          `
    )
    const row = updated.rows[0]!
    return { outcome: "written", row: mapRowToPersona(row), updatedAt: row.updated_at.toISOString() }
  },

  async setStatus(
    db: Querier,
    params: { workspaceId: string; personaId: string; status: "active" | "archived"; viewer?: { userId: string } }
  ): Promise<Persona | null> {
    const { workspaceId, personaId, status, viewer } = params
    const result = await db.query<PersonaRow>(
      viewer
        ? sql`
            UPDATE personas SET status = ${status}
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND (managed_by = 'workspace' OR (managed_by = 'user' AND owner_user_id = ${viewer.userId}))
            RETURNING ${sql.raw(SELECT_FIELDS)}
          `
        : sql`
            UPDATE personas SET status = ${status}
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND managed_by = 'workspace'
            RETURNING ${sql.raw(SELECT_FIELDS)}
          `
    )
    return result.rows[0] ? mapRowToPersona(result.rows[0]) : null
  },

  async updateAvatarUrl(
    db: Querier,
    params: { workspaceId: string; personaId: string; avatarUrl: string | null; viewer?: { userId: string } }
  ): Promise<Persona | null> {
    const { workspaceId, personaId, avatarUrl, viewer } = params
    const result = await db.query<PersonaRow>(
      viewer
        ? sql`
            UPDATE personas SET avatar_url = ${avatarUrl}
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND (managed_by = 'workspace' OR (managed_by = 'user' AND owner_user_id = ${viewer.userId}))
            RETURNING ${sql.raw(SELECT_FIELDS)}
          `
        : sql`
            UPDATE personas SET avatar_url = ${avatarUrl}
            WHERE id = ${personaId}
              AND workspace_id = ${workspaceId}
              AND managed_by = 'workspace'
            RETURNING ${sql.raw(SELECT_FIELDS)}
          `
    )
    return result.rows[0] ? mapRowToPersona(result.rows[0]) : null
  },
}

export type UpdateWorkspacePersonaResult =
  | { outcome: "written"; row: Persona; updatedAt: string }
  | { outcome: "conflict"; current: Persona | null }
