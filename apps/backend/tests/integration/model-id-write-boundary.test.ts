import { beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { createModelRegistry, OpenRouterPriceCatalog, type ModelRegistry } from "@threahq/agent-runtime"
import { PersonaConfigService, PersonaRepository } from "../../src/features/agents"
import { createUserPreferencesHandlers, UserPreferencesService } from "../../src/features/user-preferences"
import { WorkspaceSettingsService } from "../../src/features/workspace-settings"
import { userId, workspaceId } from "../../src/lib/id"
import { setupTestDatabase } from "./setup"

describe("a route-form model id from a client is stored as the model id", () => {
  let pool: Pool
  let modelRegistry: ModelRegistry

  beforeAll(async () => {
    pool = await setupTestDatabase()
    modelRegistry = createModelRegistry()
  })

  test("workspace subagent models", async () => {
    const ws = workspaceId()
    const service = new WorkspaceSettingsService(pool, modelRegistry)

    const settings = await service.updateSettings(ws, {
      subagentModels: ["openrouter:anthropic/claude-haiku-5.5", "anthropic/claude-haiku-5.5", "subq:subq-savant-1.4"],
    })

    expect(settings.subagentModels).toEqual(["anthropic/claude-haiku-5.5", "subq/subq-savant-1.4"])
  })

  test("user subagent models and voice transcription model", async () => {
    const ws = workspaceId()
    const user = userId()
    const userPreferencesService = new UserPreferencesService(pool)
    const handlers = createUserPreferencesHandlers({ userPreferencesService, modelRegistry })
    const req = {
      user: { id: user },
      workspaceId: ws,
      body: { subagentModels: ["openrouter:openai/gpt-6.1-terra"], voiceTranscriptionModel: "deepgram:nova-3" },
    } as unknown as Request
    const res = { json: () => res } as unknown as Response

    await handlers.update(req, res)

    const stored = await userPreferencesService.getPreferences(ws, user)
    expect({ subagentModels: stored.subagentModels, voice: stored.voiceTranscriptionModel }).toEqual({
      subagentModels: ["openai/gpt-6.1-terra"],
      voice: "deepgram/nova-3",
    })
  })

  test("persona model and escalation model", async () => {
    const ws = workspaceId()
    const caller = { userId: userId(), isAdmin: true }
    const service = new PersonaConfigService({
      pool,
      streamService: {} as never,
      attachmentService: {} as never,
      modelRegistry,
      priceCatalog: new OpenRouterPriceCatalog(),
      aiResidency: { isPinned: async () => false },
      routesFor: (model) => [model],
      loadModelEntitlements: async () => ({ premiumModels: false, lockedModels: false }),
      loadGovernedModels: async () => ["openai/gpt-6.1-terra"],
    })
    const created = await service.forkPersona(ws, null, "Route Tester", "workspace", caller)
    const before = (await PersonaRepository.findById(pool, ws, created.id))!

    const result = await service.updateCustom(
      ws,
      created.id,
      {
        name: before.name,
        description: before.description,
        avatarEmoji: before.avatarEmoji,
        systemPrompt: before.systemPrompt ?? "",
        model: "openrouter:anthropic/claude-haiku-5.5",
        escalationModel: "openrouter:openai/gpt-6.1-terra",
        temperature: null,
        maxTokens: null,
        enabledTools: [],
        tonePrompt: null,
        brevityPrompt: null,
      },
      before.updatedAt.toISOString(),
      caller
    )

    expect(result.outcome).toBe("written")
    const after = (await PersonaRepository.findById(pool, ws, created.id))!
    expect({ model: after.model, escalationModel: after.escalationModel }).toEqual({
      model: "anthropic/claude-haiku-5.5",
      escalationModel: "openai/gpt-6.1-terra",
    })
  })
})
