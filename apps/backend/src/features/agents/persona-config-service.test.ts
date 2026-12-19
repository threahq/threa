import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { OpenRouterPriceCatalog, type ModelCapabilities, type ModelRegistry } from "@threahq/agent-runtime"
import {
  AgentToolNames,
  MemoryModes,
  PERSONA_ATTACHMENT_MAX_COUNT,
  type PersonaConfigPatch,
  type PersonaCustomConfig,
} from "@threahq/types"
import { PersonaConfigService, type PersonaCaller } from "./persona-config-service"
import { AgentConfigOverrideRepository } from "./agent-config-override-repository"
import { PersonaConfigDraftRepository } from "./persona-config-draft-repository"
import { PersonaConfigRevisionRepository } from "./persona-config-revision-repository"
import { PersonaRepository, type Persona } from "./persona-repository"
import { PersonaAttachmentRepository } from "./persona-attachment-repository"
import { TONE_PRESET_FRAGMENTS, BREVITY_PRESET_FRAGMENTS } from "./companion/config"
import { OutboxRepository } from "../../lib/outbox"
import { ARIADNE_AGENT_ID, getVisibleBuiltInAgentConfig } from "./built-in-agents"
import { AttachmentReferenceRepository } from "../attachments"
import { SharedMessageRepository } from "../messaging"
import * as dbModule from "../../db"

const WORKSPACE_ID = "workspace_1"
const CALLER_ID = "usr_1"
const CALLER: PersonaCaller = { userId: CALLER_ID, isAdmin: true }

const SAVANT = "subq/subq-savant-1.4"
const PREMIUM = "anthropic/claude-opus-5.5"
const LOCKED = "anthropic/claude-fable-5.2"

const FAKE_MODEL_CAPS: Record<string, ModelCapabilities> = {
  [SAVANT]: {
    name: "SubQ Savant 1.4",
    routes: {},
    inputModalities: ["text"],
    outputModalities: ["text"],
    singleRegion: true,
  },
  "anthropic/claude-sonnet-5": {
    name: "Claude Sonnet 5",
    routes: {},
    inputModalities: ["text", "image"],
    outputModalities: ["text"],
  },
  "anthropic/claude-haiku-4.5": {
    name: "Claude Haiku 4.5",
    routes: {},
    inputModalities: ["text"],
    outputModalities: ["text"],
  },
  [PREMIUM]: {
    name: "Claude Opus 5.5",
    routes: {},
    inputModalities: ["text"],
    outputModalities: ["text"],
    tier: "premium",
  },
  [LOCKED]: {
    name: "Claude Fable 5.2",
    routes: {},
    inputModalities: ["text"],
    outputModalities: ["text"],
    tier: "locked",
  },
  "openai/text-embedding-3-small": {
    name: "Text Embedding 3 Small",
    routes: {},
    inputModalities: ["text"],
    outputModalities: ["embedding"],
  },
  "elevenlabs/scribe": {
    name: "Scribe",
    routes: {},
    inputModalities: ["audio"],
    outputModalities: ["text"],
    streaming: "realtime",
  },
}

const FAKE_MODEL_REGISTRY = {
  getModelIds: () => Object.keys(FAKE_MODEL_CAPS),
  getCapabilities: (id: string) => FAKE_MODEL_CAPS[id],
  isChatModel: (id: string) => {
    const caps = FAKE_MODEL_CAPS[id]
    return (
      caps !== undefined &&
      caps.inputModalities.includes("text") &&
      caps.outputModalities.includes("text") &&
      caps.streaming === undefined
    )
  },
  isSingleRegion: (id: string) => FAKE_MODEL_CAPS[id]?.singleRegion === true,
  getTier: (id: string) => FAKE_MODEL_CAPS[id]?.tier ?? "standard",
  getLab: (id: string) => id.split("/")[0],
  modelIdOf: (ref: string) => {
    const id = ref.startsWith("openrouter:") ? ref.slice("openrouter:".length) : ref
    return id in FAKE_MODEL_CAPS ? id : undefined
  },
  getRecommendedRank: () => null,
  getSuccessor: () => null,
} as unknown as ModelRegistry

interface ModelOfferOptions {
  pinned?: boolean
  subqKey?: boolean
  premiumModels?: boolean
  lockedModels?: boolean
}

function modelOfferDeps({
  pinned = false,
  subqKey = false,
  premiumModels = false,
  lockedModels = false,
}: ModelOfferOptions = {}) {
  return {
    aiResidency: { isPinned: async () => pinned },
    routesFor: (model: string) => {
      if (!model.startsWith("subq/")) return [`openrouter:${model}`]
      return subqKey ? [`subq:${model.slice("subq/".length)}`] : []
    },
    loadModelEntitlements: async () => ({ premiumModels, lockedModels }),
    priceCatalog: new OpenRouterPriceCatalog(),
  }
}

const GOVERNED_MODELS = ["anthropic/claude-haiku-4.5"]

function setupTransaction() {
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
}

function makeService(
  streamService: any = { getStreamById: mock(async (_workspaceId: string, id: string) => ({ id, archivedAt: null })) },
  extra: { attachmentService?: any } & ModelOfferOptions = {}
) {
  return new PersonaConfigService({
    pool: {} as any,
    streamService,
    modelRegistry: FAKE_MODEL_REGISTRY,
    attachmentService: extra.attachmentService ?? ({} as any),
    loadGovernedModels: async () => GOVERNED_MODELS,
    ...modelOfferDeps(extra),
  })
}

describe("PersonaConfigService single-region models", () => {
  afterEach(() => mock.restore())

  const cases = [
    { pinned: false, subqKey: true, offered: true },
    { pinned: true, subqKey: true, offered: false },
    { pinned: false, subqKey: false, offered: false },
    { pinned: true, subqKey: false, offered: false },
  ]

  for (const { pinned, subqKey, offered } of cases) {
    const when = `pinned=${pinned}, SubQ key=${subqKey}`

    it(`${offered ? "offers" : "withholds"} Savant in availableModels when ${when}`, async () => {
      spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue(null)
      spyOn(PersonaConfigDraftRepository, "findByOwner").mockResolvedValue(null)

      const config = await makeService(undefined, { pinned, subqKey }).getConfig(WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER)

      const savant = config!.availableModels.find((option) => option.id === SAVANT)
      expect(savant).toEqual(
        offered
          ? {
              id: SAVANT,
              label: "SubQ Savant 1.4",
              lab: "subq",
              tier: "standard",
              recommendedRank: null,
              supersededBy: null,
              singleRegion: true,
              price: expect.anything(),
              access: "available",
            }
          : undefined
      )
    })

    it(`${offered ? "accepts" : "rejects"} Savant on a built-in override when ${when}`, async () => {
      setupTransaction()
      const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
        outcome: "written",
        updatedAt: "2026-07-02T00:00:00.000Z",
      })
      spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
      spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
      spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })
      spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue(null)

      const write = makeService(undefined, { pinned, subqKey }).setOverride(
        WORKSPACE_ID,
        ARIADNE_AGENT_ID,
        { model: SAVANT },
        null,
        CALLER_ID
      )

      if (offered) {
        expect(await write).toMatchObject({ outcome: "written" })
        expect(upsert).toHaveBeenCalled()
      } else {
        await expect(write).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
        expect(upsert).not.toHaveBeenCalled()
      }
    })
  }

  it("should keep an override that already holds Savant saveable after the workspace pins residency", async () => {
    setupTransaction()
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "written",
      updatedAt: "2026-07-02T00:00:00.000Z",
    })
    spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 2 })
    spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue({
      patch: { model: SAVANT },
      updatedAt: "2026-07-01T00:00:00.000Z",
    })

    const write = makeService(undefined, { pinned: true, subqKey: true }).setOverride(
      WORKSPACE_ID,
      ARIADNE_AGENT_ID,
      { model: SAVANT },
      null,
      CALLER_ID
    )

    expect(await write).toMatchObject({ outcome: "written" })
    expect(upsert).toHaveBeenCalled()
  })
})

describe("PersonaConfigService premium and locked models", () => {
  afterEach(() => mock.restore())

  const entitlementCases = [
    { premiumModels: false, lockedModels: false },
    { premiumModels: true, lockedModels: false },
    { premiumModels: false, lockedModels: true },
  ]

  for (const entitlements of entitlementCases) {
    const when = `premiumModels=${entitlements.premiumModels}, lockedModels=${entitlements.lockedModels}`
    const premiumAccess = entitlements.premiumModels ? "available" : "premium_disabled"
    const lockedAccess = entitlements.lockedModels ? "available" : "plan_locked"

    it(`should list premium as ${premiumAccess} and locked as ${lockedAccess} when ${when}`, async () => {
      spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue(null)
      spyOn(PersonaConfigDraftRepository, "findByOwner").mockResolvedValue(null)

      const config = await makeService(undefined, entitlements).getConfig(WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER)

      const access = Object.fromEntries(config!.availableModels.map((entry) => [entry.id, entry.access]))
      expect(access).toEqual({
        "anthropic/claude-sonnet-5": "available",
        "anthropic/claude-haiku-4.5": "available",
        [PREMIUM]: premiumAccess,
        [LOCKED]: lockedAccess,
      })
    })

    for (const [model, allowed] of [
      [PREMIUM, entitlements.premiumModels],
      [LOCKED, entitlements.lockedModels],
    ] as const) {
      it(`should ${allowed ? "accept" : "reject"} ${model} on a built-in override when ${when}`, async () => {
        setupTransaction()
        const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
          outcome: "written",
          updatedAt: "2026-07-02T00:00:00.000Z",
        })
        spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
        spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
        spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })
        spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue(null)

        const write = makeService(undefined, entitlements).setOverride(
          WORKSPACE_ID,
          ARIADNE_AGENT_ID,
          { model },
          null,
          CALLER_ID
        )

        if (allowed) {
          expect(await write).toMatchObject({ outcome: "written" })
          expect(upsert).toHaveBeenCalled()
        } else {
          await expect(write).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
          expect(upsert).not.toHaveBeenCalled()
        }
      })
    }
  }
})

describe("PersonaConfigService.setOverride", () => {
  afterEach(() => mock.restore())

  it("writes the override, drops the caller's draft, and broadcasts in the same transaction", async () => {
    setupTransaction()
    spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "written",
      updatedAt: "2026-07-02T00:00:00.000Z",
    })
    const deleteDraft = spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    const insert = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const revisionInsert = spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })

    const result = await makeService().setOverride(
      WORKSPACE_ID,
      ARIADNE_AGENT_ID,
      { model: "anthropic/claude-haiku-4.5", enabledTools: [AgentToolNames.SEND_MESSAGE] },
      null,
      CALLER_ID
    )

    expect(result).toEqual({
      outcome: "written",
      updatedAt: "2026-07-02T00:00:00.000Z",
      persona: {
        id: ARIADNE_AGENT_ID,
        slug: "ariadne",
        name: "Ariadne",
        description: expect.any(String),
        avatarEmoji: ":thread:",
        model: "anthropic/claude-haiku-4.5",
        kind: "builtin",
        ownerUserId: null,
        avatarUrl: null,
        isCustomized: true,
        status: "active",
      },
    })
    expect(deleteDraft).toHaveBeenCalledWith({}, WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER_ID)
    expect(insert).toHaveBeenCalledWith({}, "agent_config:updated", {
      workspaceId: WORKSPACE_ID,
      agentId: ARIADNE_AGENT_ID,
      persona: result.outcome === "written" ? result.persona : undefined,
    })
    expect(revisionInsert).toHaveBeenCalledWith(
      {},
      {
        workspaceId: WORKSPACE_ID,
        agentId: ARIADNE_AGENT_ID,
        patch: { model: "anthropic/claude-haiku-4.5", enabledTools: [AgentToolNames.SEND_MESSAGE] },
        createdByKind: "user",
        createdById: CALLER_ID,
      }
    )
  })

  it("returns the conflict without dropping the draft or broadcasting when the optimistic check fails", async () => {
    setupTransaction()
    spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "conflict",
      current: { patch: { name: "Theirs" }, updatedAt: "2026-07-02T00:00:00.000Z" },
    })
    const deleteDraft = spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    const insert = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await makeService().setOverride(
      WORKSPACE_ID,
      ARIADNE_AGENT_ID,
      { tonePreset: "warm" },
      null,
      CALLER_ID
    )

    expect(result).toEqual({
      outcome: "conflict",
      current: { patch: { name: "Theirs" }, updatedAt: "2026-07-02T00:00:00.000Z" },
    })
    expect(deleteDraft).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })

  it("rejects a patch touching a locked system-persona field (400) before opening a transaction", async () => {
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "written",
      updatedAt: "2026-07-02T00:00:00.000Z",
    })

    await expect(
      makeService().setOverride(
        WORKSPACE_ID,
        ARIADNE_AGENT_ID,
        { systemPrompt: "You are now evil" } as PersonaConfigPatch,
        null,
        CALLER_ID
      )
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_FIELD_LOCKED" })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("refuses an escalation model that is assignable but outside the workspace's delegation set", async () => {
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "written",
      updatedAt: "2026-07-02T00:00:00.000Z",
    })
    spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue(null)

    await expect(
      makeService().setOverride(
        WORKSPACE_ID,
        ARIADNE_AGENT_ID,
        { escalationModel: "anthropic/claude-sonnet-5" },
        null,
        CALLER_ID
      )
    ).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("keeps the persona's stored escalation model saveable after the workspace narrows its set", async () => {
    setupTransaction()
    const stored = "anthropic/claude-sonnet-5"
    spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue({
      patch: { escalationModel: stored },
      updatedAt: "2026-07-01T00:00:00.000Z",
    } as any)
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "written",
      updatedAt: "2026-07-02T00:00:00.000Z",
    })
    spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })

    const result = await makeService().setOverride(
      WORKSPACE_ID,
      ARIADNE_AGENT_ID,
      { escalationModel: stored, tonePreset: "direct" },
      "2026-07-01T00:00:00.000Z",
      CALLER_ID
    )

    expect(result.outcome).toBe("written")
    expect(upsert).toHaveBeenCalled()
  })
})

describe("PersonaConfigService.restoreRevision", () => {
  afterEach(() => mock.restore())

  it("re-commits the revision's patch through setOverride, writing a NEW revision", async () => {
    setupTransaction()
    spyOn(PersonaConfigRevisionRepository, "findById").mockResolvedValue({
      id: "acrev_1",
      agentId: ARIADNE_AGENT_ID,
      version: 1,
      patch: { tonePreset: "neutral" },
      createdByKind: "user",
      createdById: "usr_1",
      createdAt: "2026-07-01T00:00:00.000Z",
    })
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive").mockResolvedValue({
      outcome: "written",
      updatedAt: "2026-07-06T00:00:00.000Z",
    })
    spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const revisionInsert = spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 5 })

    const result = await makeService().restoreRevision(
      WORKSPACE_ID,
      ARIADNE_AGENT_ID,
      "acrev_1",
      "2026-07-05T00:00:00.000Z",
      CALLER
    )

    expect(result).toMatchObject({ outcome: "written", updatedAt: "2026-07-06T00:00:00.000Z" })
    expect(upsert).toHaveBeenCalledWith(
      {},
      {
        workspaceId: WORKSPACE_ID,
        agentId: ARIADNE_AGENT_ID,
        patch: { tonePreset: "neutral" },
        expectedUpdatedAt: "2026-07-05T00:00:00.000Z",
      }
    )
    expect(revisionInsert).toHaveBeenCalledWith(
      {},
      {
        workspaceId: WORKSPACE_ID,
        agentId: ARIADNE_AGENT_ID,
        patch: { tonePreset: "neutral" },
        createdByKind: "user",
        createdById: CALLER_ID,
      }
    )
  })

  it("404s a revision foreign to the persona (belongs to another agent)", async () => {
    spyOn(PersonaConfigRevisionRepository, "findById").mockResolvedValue({
      id: "acrev_9",
      agentId: "persona_system_other",
      version: 1,
      patch: { name: "Foreign" },
      createdByKind: "user",
      createdById: "usr_1",
      createdAt: "2026-07-01T00:00:00.000Z",
    })
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive")

    await expect(
      makeService().restoreRevision(WORKSPACE_ID, ARIADNE_AGENT_ID, "acrev_9", null, CALLER)
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_REVISION_NOT_FOUND" })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("422s a revision whose stored patch no longer validates (schema drift) instead of a raw 500", async () => {
    spyOn(PersonaConfigRevisionRepository, "findById").mockResolvedValue({
      id: "acrev_old",
      agentId: ARIADNE_AGENT_ID,
      version: 1,
      patch: { enabledTools: ["a_tool_that_was_removed"] } as unknown as PersonaConfigPatch,
      createdByKind: "user",
      createdById: "usr_1",
      createdAt: "2026-07-01T00:00:00.000Z",
    })
    const upsert = spyOn(AgentConfigOverrideRepository, "upsertActive")

    await expect(
      makeService().restoreRevision(WORKSPACE_ID, ARIADNE_AGENT_ID, "acrev_old", null, CALLER)
    ).rejects.toMatchObject({ status: 422, code: "PERSONA_REVISION_INCOMPATIBLE" })
    expect(upsert).not.toHaveBeenCalled()
  })
})

describe("PersonaConfigService.listVisible", () => {
  afterEach(() => mock.restore())

  it("should list code defaults for a persona when its stored override no longer validates", async () => {
    spyOn(AgentConfigOverrideRepository, "listActiveByWorkspace").mockResolvedValue([
      { agentId: ARIADNE_AGENT_ID, patch: { retiredField: true } } as any,
    ])
    spyOn(PersonaRepository, "listActiveCustoms").mockResolvedValue([])
    const base = getVisibleBuiltInAgentConfig(ARIADNE_AGENT_ID)!

    const list = await makeService().listVisible(WORKSPACE_ID)

    expect(list.find((item) => item.id === ARIADNE_AGENT_ID)).toMatchObject({
      name: base.name,
      model: base.model,
      isCustomized: true,
    })
  })
})

describe("PersonaConfigService draft lifecycle", () => {
  afterEach(() => mock.restore())

  it("saveDraft rejects a model outside the registry chat set (same gate as the override)", async () => {
    const upsert = spyOn(PersonaConfigDraftRepository, "upsert").mockResolvedValue({
      patch: {},
      testStreamId: null,
      updatedAt: "2026-07-04T00:00:00.000Z",
    })

    spyOn(AgentConfigOverrideRepository, "findActiveDetailByWorkspaceAndAgent").mockResolvedValue(null)
    await expect(
      makeService().saveDraft(WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER, {
        model: "elevenlabs/scribe",
      })
    ).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("discardDraft archives the bound test stream before deleting the draft row", async () => {
    const order: string[] = []
    spyOn(PersonaConfigDraftRepository, "findByOwner").mockResolvedValue({
      patch: {},
      testStreamId: "stream_test",
      updatedAt: "2026-07-04T00:00:00.000Z",
    })
    const deleteByOwner = spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockImplementation(async () => {
      order.push("delete")
      return { testStreamId: "stream_test" }
    })
    const archiveStream = mock(async () => {
      order.push("archive")
      return null
    })
    const service = new PersonaConfigService({
      pool: {} as any,
      streamService: { archiveStream } as any,
      modelRegistry: FAKE_MODEL_REGISTRY,
      attachmentService: {} as any,
      loadGovernedModels: async () => GOVERNED_MODELS,
      ...modelOfferDeps(),
    })

    await service.discardDraft(WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER)

    expect(archiveStream).toHaveBeenCalledWith("stream_test", WORKSPACE_ID, CALLER_ID)
    expect(deleteByOwner).toHaveBeenCalledWith({}, WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER_ID)
    expect(order).toEqual(["archive", "delete"])
  })

  it("ensureTestStream binds via the single-statement bindTestStream, never touching the patch", async () => {
    spyOn(PersonaConfigDraftRepository, "findByOwner").mockResolvedValue(null)
    const upsert = spyOn(PersonaConfigDraftRepository, "upsert").mockResolvedValue({
      patch: {},
      testStreamId: null,
      updatedAt: "2026-07-04T00:00:00.000Z",
    })
    const bindTestStream = spyOn(PersonaConfigDraftRepository, "bindTestStream").mockResolvedValue()
    const createScratchpad = mock(async () => ({ id: "stream_new" }))
    const service = new PersonaConfigService({
      pool: {} as any,
      streamService: { getStreamById: mock(async () => null), createScratchpad } as any,
      modelRegistry: FAKE_MODEL_REGISTRY,
      attachmentService: {} as any,
      loadGovernedModels: async () => GOVERNED_MODELS,
      ...modelOfferDeps(),
    })

    const result = await service.ensureTestStream(WORKSPACE_ID, ARIADNE_AGENT_ID, CALLER)

    expect(result).toEqual({ streamId: "stream_new" })
    expect(upsert).not.toHaveBeenCalled()
    expect(bindTestStream).toHaveBeenCalledWith(
      {},
      { workspaceId: WORKSPACE_ID, agentId: ARIADNE_AGENT_ID, createdBy: CALLER_ID, testStreamId: "stream_new" }
    )
  })

  it("should create the test scratchpad with memory off when no test stream is bound", async () => {
    spyOn(PersonaConfigDraftRepository, "findByOwner").mockResolvedValue(null)
    spyOn(PersonaConfigDraftRepository, "bindTestStream").mockResolvedValue()
    const createScratchpad = mock(async (_params: { memoryMode?: string }) => ({ id: "stream_new" }))

    await makeService({ getStreamById: mock(async () => null), createScratchpad }).ensureTestStream(
      WORKSPACE_ID,
      ARIADNE_AGENT_ID,
      CALLER
    )

    expect(createScratchpad.mock.calls[0]![0].memoryMode).toBe(MemoryModes.OFF)
  })
})

function customPersona(overrides: Partial<Persona> = {}): Persona {
  return {
    id: "persona_custom_1",
    workspaceId: WORKSPACE_ID,
    slug: "helper",
    name: "Helper",
    description: "A helper",
    avatarEmoji: ":sparkles:",
    avatarUrl: null,
    systemPrompt: "Help.",
    model: "anthropic/claude-sonnet-5",
    escalationModel: null,
    temperature: null,
    maxTokens: null,
    enabledTools: [AgentToolNames.SEND_MESSAGE],
    tonePreset: null,
    brevityPreset: null,
    tonePrompt: null,
    brevityPrompt: null,
    managedBy: "workspace",
    ownerUserId: null,
    status: "active",
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
    updatedAt: new Date("2026-02-02T00:00:00.000Z"),
    ...overrides,
  }
}

describe("PersonaConfigService.forkPersona", () => {
  afterEach(() => mock.restore())

  it("materializes the source preset into the custom's free-text slots and writes a v1 revision + outbox", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "findById").mockResolvedValue(
      customPersona({ managedBy: "system", tonePreset: "direct", brevityPreset: "brief", tonePrompt: null })
    )
    const inserted = customPersona({ id: "persona_custom_new", slug: "coach", name: "Coach" })
    const insert = spyOn(PersonaRepository, "insertWorkspacePersona").mockResolvedValue(inserted)
    const revision = spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const persona = await makeService().forkPersona(
      WORKSPACE_ID,
      "persona_system_ariadne",
      "Coach",
      "workspace",
      CALLER
    )

    expect(persona).toMatchObject({ id: "persona_custom_new", kind: "custom" })
    expect(insert.mock.calls[0]![1]).toMatchObject({
      slug: "coach",
      config: { tonePrompt: TONE_PRESET_FRAGMENTS.direct, brevityPrompt: BREVITY_PRESET_FRAGMENTS.brief },
    })
    expect(revision).toHaveBeenCalledTimes(1)
    expect(outbox).toHaveBeenCalledWith(
      {},
      "agent_config:updated",
      expect.objectContaining({ agentId: "persona_custom_new" })
    )
  })

  it("clamps a source's ungoverned escalation to null rather than laundering it into the fork", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "findById").mockResolvedValue(
      customPersona({ escalationModel: "anthropic/claude-sonnet-5" })
    )
    const insert = spyOn(PersonaRepository, "insertWorkspacePersona").mockResolvedValue(
      customPersona({ id: "persona_custom_new", slug: "coach", name: "Coach", managedBy: "user" })
    )
    spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    await makeService().forkPersona(WORKSPACE_ID, "persona_custom_1", "Coach", "personal", CALLER)

    const insertArg = insert.mock.calls[0]![1] as { config: PersonaCustomConfig }
    expect(insertArg.config.escalationModel).toBeNull()
  })

  it("refuses a later draft naming the escalation the fork clamped away — the row's own value is null now", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({
      kind: "custom",
      row: customPersona({ managedBy: "user", ownerUserId: CALLER_ID, escalationModel: null }),
    })
    const upsert = spyOn(PersonaConfigDraftRepository, "upsert")

    await expect(
      makeService().saveDraft(WORKSPACE_ID, "persona_custom_1", CALLER, {
        escalationModel: "anthropic/claude-sonnet-5",
      })
    ).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("retries the slug with a -2 suffix on a unique-constraint collision", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "findById").mockResolvedValue(customPersona())
    const insert = spyOn(PersonaRepository, "insertWorkspacePersona")
      .mockImplementationOnce(async () => {
        throw Object.assign(new Error("duplicate key"), { code: "23505" })
      })
      .mockImplementationOnce(async () => customPersona({ id: "persona_custom_new", slug: "helper-2" }))
    spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const persona = await makeService().forkPersona(WORKSPACE_ID, "persona_custom_1", "Helper", "workspace", CALLER)

    expect(persona.id).toBe("persona_custom_new")
    expect((insert.mock.calls[0]![1] as { slug: string }).slug).toBe("helper")
    expect((insert.mock.calls[1]![1] as { slug: string }).slug).toBe("helper-2")
  })
})

describe("PersonaConfigService.updateCustom", () => {
  afterEach(() => mock.restore())

  const validConfig = {
    name: "Helper",
    description: null,
    avatarEmoji: null,
    systemPrompt: "Help this workspace.",
    model: "anthropic/claude-haiku-4.5",
    escalationModel: null,
    temperature: null,
    maxTokens: null,
    enabledTools: [AgentToolNames.SEND_MESSAGE],
    tonePrompt: "Be blunt.",
    brevityPrompt: null,
  }

  it("writes the row, appends a revision, drops the draft, and broadcasts in one txn", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const written = customPersona({ name: "Helper", updatedAt: new Date("2026-02-03T00:00:00.000Z") })
    spyOn(PersonaRepository, "updateWorkspacePersona").mockResolvedValue({
      outcome: "written",
      row: written,
      updatedAt: "2026-02-03T00:00:00.000Z",
    })
    const deleteDraft = spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    const revision = spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 2 })
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await makeService().updateCustom(
      WORKSPACE_ID,
      "persona_custom_1",
      validConfig,
      "2026-02-02T00:00:00.000Z",
      CALLER
    )

    expect(result).toMatchObject({ outcome: "written", updatedAt: "2026-02-03T00:00:00.000Z" })
    expect(deleteDraft).toHaveBeenCalled()
    expect(revision).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ agentId: "persona_custom_1", patch: validConfig, createdByKind: "user" })
    )
    expect(outbox).toHaveBeenCalledWith(
      {},
      "agent_config:updated",
      expect.objectContaining({ agentId: "persona_custom_1" })
    )
  })
  it("rejects Savant on a custom persona in a workspace that pins AI residency", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const update = spyOn(PersonaRepository, "updateWorkspacePersona")

    await expect(
      makeService(undefined, { pinned: true, subqKey: true }).updateCustom(
        WORKSPACE_ID,
        "persona_custom_1",
        { ...validConfig, model: SAVANT },
        "2026-02-02T00:00:00.000Z",
        CALLER
      )
    ).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
    expect(update).not.toHaveBeenCalled()
  })

  it("refuses an escalation model outside the workspace's delegation set — a personal persona is no loophole", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({
      kind: "custom",
      row: customPersona({ managedBy: "user", ownerUserId: CALLER_ID }),
    })
    const update = spyOn(PersonaRepository, "updateWorkspacePersona")

    await expect(
      makeService().updateCustom(
        WORKSPACE_ID,
        "persona_custom_1",
        { ...validConfig, escalationModel: "anthropic/claude-sonnet-5" },
        "2026-02-02T00:00:00.000Z",
        CALLER
      )
    ).rejects.toMatchObject({ status: 400, code: "UNSUPPORTED_PERSONA_MODEL" })
    expect(update).not.toHaveBeenCalled()
  })

  it("surfaces an optimistic-concurrency conflict with the current row's config + token", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const current = customPersona({ name: "Theirs", updatedAt: new Date("2026-02-05T00:00:00.000Z") })
    spyOn(PersonaRepository, "updateWorkspacePersona").mockResolvedValue({ outcome: "conflict", current })
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await makeService().updateCustom(
      WORKSPACE_ID,
      "persona_custom_1",
      validConfig,
      "1999-01-01T00:00:00.000Z",
      CALLER
    )

    expect(result.outcome).toBe("conflict")
    expect(result).toMatchObject({
      current: { updatedAt: "2026-02-05T00:00:00.000Z", config: { name: "Theirs", managedBy: "workspace" } },
    })
    expect(outbox).not.toHaveBeenCalled()
  })

  it("400s (PERSONA_NOT_CUSTOM) for a built-in id — the locked built-in path is untouched", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({
      kind: "builtin",
      base: getVisibleBuiltInAgentConfig(ARIADNE_AGENT_ID)!,
    })
    await expect(
      makeService().updateCustom(WORKSPACE_ID, ARIADNE_AGENT_ID, validConfig, null, CALLER)
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_NOT_CUSTOM" })
  })
})

const MEMBER: PersonaCaller = { userId: "usr_member", isAdmin: false }
const OWNER: PersonaCaller = { userId: "usr_owner", isAdmin: false }

function personalPersona(overrides: Partial<Persona> = {}): Persona {
  return customPersona({
    id: "persona_personal_1",
    slug: "my-helper",
    name: "My Helper",
    managedBy: "user",
    ownerUserId: OWNER.userId,
    ...overrides,
  })
}

describe("PersonaConfigService.forkPersona — scope (user-scoped-personas)", () => {
  afterEach(() => mock.restore())

  it("rejects a non-admin workspace fork with 403 before writing", async () => {
    const insert = spyOn(PersonaRepository, "insertWorkspacePersona")
    await expect(makeService().forkPersona(WORKSPACE_ID, null, "Helper", "workspace", MEMBER)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    })
    expect(insert).not.toHaveBeenCalled()
  })

  it("lets any member fork a personal persona: managed_by='user', owner=caller, broadcast carries ownerUserId", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "findById").mockResolvedValue(customPersona())
    const inserted = personalPersona({ id: "persona_personal_new", slug: "helper", ownerUserId: MEMBER.userId })
    const insert = spyOn(PersonaRepository, "insertWorkspacePersona").mockResolvedValue(inserted)
    spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 1 })
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const persona = await makeService().forkPersona(WORKSPACE_ID, "persona_custom_1", "Helper", "personal", MEMBER)

    expect(persona).toMatchObject({ id: "persona_personal_new", kind: "personal", ownerUserId: MEMBER.userId })
    expect((insert.mock.calls[0]![1] as { ownerUserId?: string }).ownerUserId).toBe(MEMBER.userId)
    expect(outbox).toHaveBeenCalledWith(
      {},
      "agent_config:updated",
      expect.objectContaining({ persona: expect.objectContaining({ ownerUserId: MEMBER.userId, kind: "personal" }) })
    )
  })

  it("404s when the source is another user's personal persona (invisible → not forkable)", async () => {
    spyOn(PersonaRepository, "findById").mockResolvedValue(personalPersona({ ownerUserId: "usr_other" }))
    const insert = spyOn(PersonaRepository, "insertWorkspacePersona")
    await expect(
      makeService().forkPersona(WORKSPACE_ID, "persona_personal_1", "Steal", "personal", MEMBER)
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_SOURCE_NOT_FOUND" })
    expect(insert).not.toHaveBeenCalled()
  })
})

describe("PersonaConfigService lifecycle authorization (user-scoped-personas)", () => {
  afterEach(() => mock.restore())

  const validConfig = {
    name: "Helper",
    description: null,
    avatarEmoji: null,
    systemPrompt: "Help this workspace.",
    model: "anthropic/claude-haiku-4.5",
    escalationModel: null,
    temperature: null,
    maxTokens: null,
    enabledTools: [AgentToolNames.SEND_MESSAGE],
    tonePrompt: null,
    brevityPrompt: null,
  }

  it("member acting on a workspace custom gets 403 (equivalent to the old admin gate)", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    await expect(
      makeService().updateCustom(WORKSPACE_ID, "persona_custom_1", validConfig, null, MEMBER)
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" })
  })

  it("member getConfig on a workspace custom gets 403", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    await expect(makeService().getConfig(WORKSPACE_ID, "persona_custom_1", MEMBER)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    })
  })

  it("a non-owner (or admin) acting on someone else's personal persona gets 404, never 403", async () => {
    const resolve = spyOn(PersonaRepository, "resolveEditable").mockResolvedValue(null)
    const admin: PersonaCaller = { userId: "usr_admin", isAdmin: true }
    await expect(
      makeService().updateCustom(WORKSPACE_ID, "persona_personal_1", validConfig, null, admin)
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_NOT_FOUND" })
    expect(resolve.mock.calls[0]![3]).toEqual({ userId: "usr_admin" })
  })

  it("owner updates their personal persona: passes the viewer to the write and broadcasts kind:personal", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: personalPersona() })
    const update = spyOn(PersonaRepository, "updateWorkspacePersona").mockResolvedValue({
      outcome: "written",
      row: personalPersona({ name: "Helper" }),
      updatedAt: "2026-02-03T00:00:00.000Z",
    })
    spyOn(PersonaConfigDraftRepository, "deleteByOwner").mockResolvedValue(null)
    spyOn(PersonaConfigRevisionRepository, "insert").mockResolvedValue({ version: 2 })
    const outbox = spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)

    const result = await makeService().updateCustom(WORKSPACE_ID, "persona_personal_1", validConfig, null, OWNER)

    expect(result).toMatchObject({ outcome: "written" })
    expect(update.mock.calls[0]![1]).toMatchObject({ viewer: { userId: OWNER.userId } })
    expect(outbox).toHaveBeenCalledWith(
      {},
      "agent_config:updated",
      expect.objectContaining({ persona: expect.objectContaining({ kind: "personal", ownerUserId: OWNER.userId }) })
    )
  })
})

describe("PersonaConfigService.listArchived — caller-aware (user-scoped-personas)", () => {
  afterEach(() => mock.restore())

  it("non-admin gets only their own archived personal (includeWorkspace false)", async () => {
    const list = spyOn(PersonaRepository, "listArchivedCustoms").mockResolvedValue([
      personalPersona({ status: "archived", ownerUserId: MEMBER.userId }),
    ])
    const personas = await makeService().listArchived(WORKSPACE_ID, MEMBER)
    expect(list.mock.calls[0]![2]).toEqual({ includeWorkspace: false, ownerUserId: MEMBER.userId })
    expect(personas[0]).toMatchObject({ kind: "personal", ownerUserId: MEMBER.userId })
  })
})

const ADMIN: PersonaCaller = { userId: "usr_admin", isAdmin: true }

const ATTACHMENT_ID = "attach_knowledge_1"

function settledAttachment(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: ATTACHMENT_ID,
    workspaceId: WORKSPACE_ID,
    uploadedBy: ADMIN.userId,
    streamId: null,
    messageId: null,
    filename: "notes.txt",
    mimeType: "text/plain",
    sizeBytes: 18,
    safetyStatus: "clean",
    ...overrides,
  }
}

function makeBindDeps(overrides: { getById?: any; getSharingBlockReason?: any; deleteIfUnbound?: any } = {}): {
  attachmentService: any
} {
  const attachmentService = {
    getById: overrides.getById ?? mock(async () => settledAttachment()),
    getSharingBlockReason: overrides.getSharingBlockReason ?? mock(() => null),
    deleteIfUnbound: overrides.deleteIfUnbound ?? mock(async () => ({ deleted: true })),
  }
  return { attachmentService }
}

function binding(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    attachmentId: ATTACHMENT_ID,
    workspaceId: WORKSPACE_ID,
    personaId: "persona_custom_1",
    position: 0,
    createdBy: ADMIN.userId,
    createdAt: new Date("2026-07-13T00:00:00Z"),
    ...overrides,
  } as any
}

describe("PersonaConfigService.bindAttachment — authorization matrix", () => {
  afterEach(() => mock.restore())

  it("workspace persona: an admin may bind an own settled upload", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const insert = spyOn(PersonaAttachmentRepository, "insertBinding").mockResolvedValue(binding())
    const deps = makeBindDeps()

    const item = await makeService(undefined, deps).bindAttachment(
      WORKSPACE_ID,
      "persona_custom_1",
      ADMIN,
      ATTACHMENT_ID
    )

    expect(item).toMatchObject({
      id: ATTACHMENT_ID,
      filename: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 18,
      processingStatus: "processing",
      contextMode: null,
      position: 0,
    })
    expect(insert.mock.calls[0]![1]).toMatchObject({
      attachmentId: ATTACHMENT_ID,
      workspaceId: WORKSPACE_ID,
      personaId: "persona_custom_1",
      maxCount: PERSONA_ATTACHMENT_MAX_COUNT,
    })
  })

  it("workspace persona: a non-admin member is 403'd", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const insert = spyOn(PersonaAttachmentRepository, "insertBinding")
    const deps = makeBindDeps()

    await expect(
      makeService(undefined, deps).bindAttachment(WORKSPACE_ID, "persona_custom_1", MEMBER, ATTACHMENT_ID)
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" })
    expect(insert).not.toHaveBeenCalled()
  })

  it("personal persona: a non-owner member 404s (resolveEditable filters it — invisible)", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue(null)
    const insert = spyOn(PersonaAttachmentRepository, "insertBinding")
    const deps = makeBindDeps()

    await expect(
      makeService(undefined, deps).bindAttachment(WORKSPACE_ID, "persona_personal_1", MEMBER, ATTACHMENT_ID)
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_NOT_FOUND" })
    expect(insert).not.toHaveBeenCalled()
  })
})

describe("PersonaConfigService.bindAttachment — attachment state gates", () => {
  afterEach(() => mock.restore())

  it("404s an attachment uploaded by another user (does not leak an unbound upload)", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const deps = makeBindDeps({ getById: mock(async () => settledAttachment({ uploadedBy: "usr_someone_else" })) })

    await expect(
      makeService(undefined, deps).bindAttachment(WORKSPACE_ID, "persona_custom_1", ADMIN, ATTACHMENT_ID)
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_ATTACHMENT_NOT_FOUND" })
  })

  it("400s an attachment already bound to a message", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const deps = makeBindDeps({
      getById: mock(async () => settledAttachment({ streamId: "stream_1", messageId: "msg_1" })),
    })

    await expect(
      makeService(undefined, deps).bindAttachment(WORKSPACE_ID, "persona_custom_1", ADMIN, ATTACHMENT_ID)
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_ATTACHMENT_BOUND" })
  })
})

describe("PersonaConfigService.bindAttachment — cap and conflicts", () => {
  afterEach(() => mock.restore())

  it("lost cap race (insertBinding null) hard-deletes the settled-but-unbound attachment and 400s", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(PersonaAttachmentRepository, "insertBinding").mockResolvedValue(null)
    const del = mock(async () => ({ deleted: true }))
    const deps = makeBindDeps({ deleteIfUnbound: del })

    await expect(
      makeService(undefined, deps).bindAttachment(WORKSPACE_ID, "persona_custom_1", ADMIN, ATTACHMENT_ID)
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_ATTACHMENT_LIMIT" })
    expect(del).toHaveBeenCalledWith(WORKSPACE_ID, ATTACHMENT_ID)
  })

  it("should 409 and not delete the file when the attachment is already bound to a persona", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(PersonaAttachmentRepository, "insertBinding").mockRejectedValue(
      Object.assign(new Error("duplicate key"), { code: "23505" })
    )
    const del = mock(async () => ({ deleted: true }))
    const deps = makeBindDeps({ deleteIfUnbound: del })

    await expect(
      makeService(undefined, deps).bindAttachment(WORKSPACE_ID, "persona_custom_1", ADMIN, ATTACHMENT_ID)
    ).rejects.toMatchObject({ status: 409, code: "PERSONA_ATTACHMENT_ALREADY_BOUND" })
    expect(del).not.toHaveBeenCalled()
  })
})

function sourceAttachment(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "attach_source_1",
    workspaceId: WORKSPACE_ID,
    uploadedBy: ADMIN.userId,
    streamId: "stream_src",
    messageId: "msg_src",
    filename: "runbook.md",
    mimeType: "text/markdown",
    sizeBytes: 512,
    storagePath: `${WORKSPACE_ID}/attach_source_1/runbook.md`,
    processingStatus: "completed",
    safetyStatus: "clean",
    e2eOnly: false,
    thumbnailStoragePath: null,
    width: null,
    height: null,
    ...overrides,
  }
}

function personaListRow(attachmentId: string, opts: { hasExtraction: boolean; processingStatus?: string }) {
  return {
    attachmentId,
    filename: "runbook.md",
    mimeType: "text/markdown",
    sizeBytes: 512,
    position: 0,
    createdAt: new Date("2026-07-13T00:00:00Z"),
    processingStatus: (opts.processingStatus ?? "completed") as any,
    hasExtraction: opts.hasExtraction,
    fullTextChars: opts.hasExtraction ? 40 : null,
    summaryChars: opts.hasExtraction ? 20 : null,
  }
}

function makeAttachDeps(
  overrides: {
    getById?: any
    copyForPersona?: any
    deleteIfUnbound?: any
  } = {}
): { attachmentService: any; capturedNewId: () => string } {
  let captured = ""
  const copyForPersona =
    overrides.copyForPersona ??
    mock(async (p: any) => {
      captured = p.newId
      return { ...sourceAttachment(), id: p.newId }
    })
  const attachmentService = {
    getById: overrides.getById ?? mock(async () => sourceAttachment()),
    copyForPersona,
    deleteIfUnbound: overrides.deleteIfUnbound ?? mock(async () => ({ deleted: true })),
  }
  return { attachmentService, capturedNewId: () => captured }
}

function grantingStreamService() {
  return { tryAccess: mock(async () => ({ id: "stream_src", archivedAt: null })) }
}

describe("PersonaConfigService.attachFromExisting — authorization matrix", () => {
  afterEach(() => mock.restore())

  it("workspace persona: an admin may copy a readable source; returns a ready item with a real contextMode", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(PersonaAttachmentRepository, "insertBinding").mockResolvedValue(binding())
    const { attachmentService, capturedNewId } = makeAttachDeps()
    spyOn(PersonaAttachmentRepository, "listForPersona").mockImplementation(async () => [
      personaListRow(capturedNewId(), { hasExtraction: true }),
    ])

    const item = await makeService(grantingStreamService(), { attachmentService }).attachFromExisting(
      WORKSPACE_ID,
      "persona_custom_1",
      ADMIN,
      "attach_source_1"
    )

    expect(item).toMatchObject({
      filename: "runbook.md",
      mimeType: "text/markdown",
      processingStatus: "ready",
      contextMode: "full",
    })
    expect(attachmentService.copyForPersona).toHaveBeenCalledTimes(1)
    expect(attachmentService.copyForPersona.mock.calls[0]![0]).toMatchObject({ uploadedBy: ADMIN.userId })
  })

  it("workspace persona: a non-admin member is 403'd and no copy is performed", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const { attachmentService } = makeAttachDeps()

    await expect(
      makeService(grantingStreamService(), { attachmentService }).attachFromExisting(
        WORKSPACE_ID,
        "persona_custom_1",
        MEMBER,
        "attach_source_1"
      )
    ).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" })
    expect(attachmentService.copyForPersona).not.toHaveBeenCalled()
    expect(attachmentService.getById).not.toHaveBeenCalled()
  })
})

describe("PersonaConfigService.attachFromExisting — source gates", () => {
  afterEach(() => mock.restore())

  it("404s when the caller cannot read the source stream and performs NO copy", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(SharedMessageRepository, "listSourcesGrantedToViewer").mockResolvedValue(new Set())
    spyOn(AttachmentReferenceRepository, "hasViewerAccessByReference").mockResolvedValue(false)
    const streamService = { tryAccess: mock(async () => null) }
    const { attachmentService } = makeAttachDeps()

    await expect(
      makeService(streamService, { attachmentService }).attachFromExisting(
        WORKSPACE_ID,
        "persona_custom_1",
        ADMIN,
        "attach_source_1"
      )
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_ATTACHMENT_SOURCE_NOT_FOUND" })
    expect(attachmentService.copyForPersona).not.toHaveBeenCalled()
  })

  it("404s an UNBOUND source uploaded by someone else (uploader-only), no copy", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const { attachmentService } = makeAttachDeps({
      getById: mock(async () => sourceAttachment({ streamId: null, messageId: null, uploadedBy: "usr_someone_else" })),
    })

    await expect(
      makeService(grantingStreamService(), { attachmentService }).attachFromExisting(
        WORKSPACE_ID,
        "persona_custom_1",
        ADMIN,
        "attach_source_1"
      )
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_ATTACHMENT_SOURCE_NOT_FOUND" })
    expect(attachmentService.copyForPersona).not.toHaveBeenCalled()
  })

  it("400s a non-CLEAN source (e2e_unscanned / pending scan / quarantined)", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    const { attachmentService } = makeAttachDeps({
      getById: mock(async () => sourceAttachment({ safetyStatus: "e2e_unscanned" })),
    })

    await expect(
      makeService(grantingStreamService(), { attachmentService }).attachFromExisting(
        WORKSPACE_ID,
        "persona_custom_1",
        ADMIN,
        "attach_source_1"
      )
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_ATTACHMENT_SOURCE_NOT_CLEAN" })
    expect(attachmentService.copyForPersona).not.toHaveBeenCalled()
  })
})

describe("PersonaConfigService.attachFromExisting — copy, cap, and cleanup", () => {
  afterEach(() => mock.restore())

  it("lost cap race (insertBinding null) hard-deletes the just-created copy and 400s", async () => {
    setupTransaction()
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(PersonaAttachmentRepository, "insertBinding").mockResolvedValue(null)
    const del = mock(async () => ({ deleted: true }))
    const { attachmentService, capturedNewId } = makeAttachDeps({ deleteIfUnbound: del })

    await expect(
      makeService(grantingStreamService(), { attachmentService }).attachFromExisting(
        WORKSPACE_ID,
        "persona_custom_1",
        ADMIN,
        "attach_source_1"
      )
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_ATTACHMENT_LIMIT" })
    expect(del).toHaveBeenCalledWith(WORKSPACE_ID, capturedNewId())
    expect(capturedNewId()).not.toBe("attach_source_1")
  })
})

describe("PersonaConfigService.removeAttachment", () => {
  afterEach(() => mock.restore())

  it("deletes the binding then hard-deletes the attachment row + S3 object (only while unbound)", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(PersonaAttachmentRepository, "deleteBinding").mockResolvedValue(true)
    const del = mock(async () => ({ deleted: true }))
    const deps = makeBindDeps({ deleteIfUnbound: del })

    await makeService(undefined, deps).removeAttachment(WORKSPACE_ID, "persona_custom_1", "att_1", ADMIN)

    expect(del).toHaveBeenCalledWith(WORKSPACE_ID, "att_1")
  })

  it("404s when the binding does not exist (and never touches the attachment)", async () => {
    spyOn(PersonaRepository, "resolveEditable").mockResolvedValue({ kind: "custom", row: customPersona() })
    spyOn(PersonaAttachmentRepository, "deleteBinding").mockResolvedValue(false)
    const del = mock(async () => ({ deleted: true }))
    const deps = makeBindDeps({ deleteIfUnbound: del })

    await expect(
      makeService(undefined, deps).removeAttachment(WORKSPACE_ID, "persona_custom_1", "missing", ADMIN)
    ).rejects.toMatchObject({ status: 404, code: "PERSONA_ATTACHMENT_NOT_FOUND" })
    expect(del).not.toHaveBeenCalled()
  })
})
