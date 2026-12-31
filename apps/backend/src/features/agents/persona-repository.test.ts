import { describe, expect, test } from "bun:test"
import { AgentToolNames } from "@threahq/types"
import { ARIADNE_AGENT_ID, EMPTY_AGENT_ID } from "./built-in-agents"
import { BUILT_IN_AGENT_CONFIG_TIMESTAMP, PersonaRepository } from "./persona-repository"

function createDb(rowsByQuery: unknown[][]) {
  const queries: unknown[] = []
  return {
    queries,
    query: async (query: unknown) => {
      queries.push(query)
      return { rows: rowsByQuery.shift() ?? [] }
    },
  } as any
}

const workspacePersonaRow = {
  id: "persona_workspace_helper",
  workspace_id: "workspace_1",
  slug: "helper",
  name: "Helper",
  description: "Workspace helper",
  avatar_emoji: ":sparkles:",
  system_prompt: "Help this workspace.",
  model: "openrouter:anthropic/claude-haiku-4.5",
  escalation_model: null,
  temperature: "0.2",
  max_tokens: 1000,
  enabled_tools: [AgentToolNames.READ_URL],
  tone_prompt: null,
  brevity_prompt: null,
  avatar_url: null,
  managed_by: "workspace",
  owner_user_id: null,
  status: "active",
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
}

const personalPersonaRow = {
  ...workspacePersonaRow,
  id: "persona_personal_helper",
  slug: "mine",
  name: "My Helper",
  managed_by: "user",
  owner_user_id: "user_owner",
}

const customConfig = {
  name: "Helper",
  description: "Workspace helper",
  avatarEmoji: ":sparkles:",
  systemPrompt: "Help this workspace.",
  model: "openrouter:anthropic/claude-haiku-4.5",
  escalationModel: null,
  temperature: 0.2,
  maxTokens: 1000,
  enabledTools: [AgentToolNames.READ_URL],
  tonePrompt: null,
  brevityPrompt: null,
}

describe("PersonaRepository built-in agent config", () => {
  test("resolves Ariadne from code without requiring a personas row", async () => {
    const persona = await PersonaRepository.findById(createDb([]), "workspace_1", ARIADNE_AGENT_ID)

    expect(persona).toMatchObject({
      id: ARIADNE_AGENT_ID,
      slug: "ariadne",
      name: "Ariadne",
      model: "anthropic/claude-haiku-5.5",
      managedBy: "system",
      status: "active",
    })
    expect(persona?.systemPrompt).toContain("You are Ariadne")
    expect(persona?.enabledTools).toContain(AgentToolNames.GITHUB_PULLS)
    expect(persona?.createdAt.toISOString()).toBe(BUILT_IN_AGENT_CONFIG_TIMESTAMP.toISOString())
  })

  test("applies workspace override patches to built-ins", async () => {
    const db = createDb([
      [
        {
          agent_id: ARIADNE_AGENT_ID,
          patch: {
            model: "openrouter:anthropic/claude-haiku-4.5",
            enabledTools: [AgentToolNames.READ_URL],
          },
        },
      ],
    ])

    const persona = await PersonaRepository.findById(db, "workspace_1", ARIADNE_AGENT_ID)

    expect(persona?.model).toBe("openrouter:anthropic/claude-haiku-4.5")
    expect(persona?.enabledTools).toEqual([AgentToolNames.READ_URL])
  })

  test("rejects invalid workspace override patches", async () => {
    const db = createDb([
      [
        {
          agent_id: ARIADNE_AGENT_ID,
          patch: { model: "" },
        },
      ],
    ])

    await expect(PersonaRepository.findById(db, "workspace_1", ARIADNE_AGENT_ID)).rejects.toThrow(
      "Invalid agent config override"
    )
  })

  test("does not return Ariadne as default when a workspace disables it", async () => {
    const db = createDb([
      [
        {
          agent_id: ARIADNE_AGENT_ID,
          patch: { status: "disabled" },
        },
      ],
    ])

    const persona = await PersonaRepository.getSystemDefault(db, "workspace_1")

    expect(persona).toBeNull()
  })

  test("lists visible built-ins and workspace personas but not internal built-ins", async () => {
    const personas = await PersonaRepository.listForWorkspace(
      createDb([[], [workspacePersonaRow]]),
      "workspace_1",
      "user_viewer"
    )

    expect(personas.map((persona) => persona.id)).toEqual([ARIADNE_AGENT_ID, "persona_workspace_helper"])
    expect(personas.some((persona) => persona.id === EMPTY_AGENT_ID)).toBe(false)
    expect(personas[1]).toMatchObject({
      workspaceId: "workspace_1",
      managedBy: "workspace",
      systemPrompt: "Help this workspace.",
    })
  })

  test("listForWorkspace scopes personal rows to the viewer (owner filter in the SQL + bound viewer id)", async () => {
    const db = createDb([[], [workspacePersonaRow, personalPersonaRow]])
    const personas = await PersonaRepository.listForWorkspace(db, "workspace_1", "user_owner")

    const personasQuery = db.queries[1] as { text: string; values: unknown[] }
    expect(personasQuery.text).toContain("managed_by <> 'user' OR owner_user_id =")
    expect(personasQuery.values).toContain("user_owner")
    expect(personas.map((p) => p.id)).toEqual([ARIADNE_AGENT_ID, "persona_workspace_helper", "persona_personal_helper"])
    expect(personas[2]).toMatchObject({ managedBy: "user", ownerUserId: "user_owner" })
  })
})

describe("PersonaRepository custom write layer", () => {
  test("updateWorkspacePersona conflicts when expectedUpdatedAt mismatches the locked row", async () => {
    const db = createDb([[workspacePersonaRow]])
    const result = await PersonaRepository.updateWorkspacePersona(db, {
      workspaceId: "workspace_1",
      personaId: "persona_workspace_helper",
      expectedUpdatedAt: "1999-01-01T00:00:00.000Z",
      config: customConfig,
    })
    expect(result.outcome).toBe("conflict")
    expect(db.queries).toHaveLength(1)
  })
})

describe("PersonaRepository personal-persona visibility (user-scoped-personas)", () => {
  const coachWorkspaceRow = {
    ...workspacePersonaRow,
    id: "persona_ws_coach",
    slug: "coach",
    name: "Coach",
    managed_by: "workspace",
    owner_user_id: null,
  }
  const coachPersonalRow = {
    ...personalPersonaRow,
    id: "persona_personal_coach",
    slug: "coach",
    name: "My Coach",
    managed_by: "user",
    owner_user_id: "user_owner",
  }

  test("should find Ariadne by slug when the workspace keeps her on, and not when it disables her", async () => {
    const disabled = { agent_id: ARIADNE_AGENT_ID, patch: { status: "disabled" } }
    const idsFor = async (overrides: unknown[]) =>
      (await PersonaRepository.findBySlugs(createDb([overrides, []]), ["ariadne"], "workspace_1")).map(({ id }) => id)

    expect({ on: await idsFor([]), off: await idsFor([disabled]) }).toEqual({ on: [ARIADNE_AGENT_ID], off: [] })
  })

  test("findBySlugs: the owner's own personal row shadows a same-slug workspace custom (order-independent)", async () => {
    const wsFirst = createDb([[], [coachWorkspaceRow, coachPersonalRow]])
    const a = await PersonaRepository.findBySlugs(wsFirst, ["coach"], "workspace_1", "user_owner")
    expect(a.map((p) => p.id)).toEqual(["persona_personal_coach"])

    const personalFirst = createDb([[], [coachPersonalRow, coachWorkspaceRow]])
    const b = await PersonaRepository.findBySlugs(personalFirst, ["coach"], "workspace_1", "user_owner")
    expect(b.map((p) => p.id)).toEqual(["persona_personal_coach"])
  })
})
