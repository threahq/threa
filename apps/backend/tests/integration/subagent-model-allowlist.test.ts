/**
 * Which models a persona may actually delegate to, decided where the model
 * crosses the boundary rather than where the tool was described.
 *
 * Three gates in one order (INV-33, `resolveSubagentModels`): the offer rule
 * says what the workspace can run, its `subagentModels` says what it pays for, and the
 * invoking user's own list narrows that. All three are re-resolved at
 * execution, so an allowlist that moved mid-turn cannot be used to delegate
 * off-policy — and a refusal carries the current set, so the model's next
 * attempt is a choice rather than another guess.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { createModelRegistry, type ModelRegistry } from "@threahq/agent-runtime"
import { DEFAULT_SUBAGENT_MODELS } from "@threahq/types"
import { loadModelOffer } from "../../src/features/agents"
import { createStartSubagentTool } from "../../src/features/agents/tools"
import { StreamEventRepository } from "../../src/features/streams"
import { SubagentService, startSubagent, resolveSubagentModels } from "../../src/features/subagents"
import { UserPreferencesService } from "../../src/features/user-preferences"
import { WorkspaceSettingsService } from "../../src/features/workspace-settings"
import { setupIsolatedTestDatabase } from "./setup"
import { createParams, createSubagentTestContext, type SubagentTestContext } from "./subagent-support"

const OFF_POLICY_MODEL = "openrouter:anthropic/claude-opus-5"
const SINGLE_REGION_MODEL = "subq:subq-savant-1.4"
const EXEC_OPTS = { toolCallId: "call_1" }

let pool: Pool
let cleanup: () => Promise<void>
let ctx: SubagentTestContext
let subagentService: SubagentService
let workspaceSettingsService: WorkspaceSettingsService
let userPreferencesService: UserPreferencesService
let modelRegistry: ModelRegistry

beforeAll(async () => {
  const db = await setupIsolatedTestDatabase("subagent-allowlist")
  pool = db.pool
  cleanup = db.cleanup
  ctx = await createSubagentTestContext(pool, "allowlist")
  subagentService = new SubagentService({ pool, streamService: ctx.streamService })
  modelRegistry = createModelRegistry()
  workspaceSettingsService = new WorkspaceSettingsService(pool, modelRegistry)
  userPreferencesService = new UserPreferencesService(pool)
})

afterAll(async () => {
  await cleanup()
})

/** Whether the workspace under test keeps AI on regionally-runnable models. */
let residencyPinned = false

/** The offer rule as `server.ts` wires it, on a deployment that has every provider's key. */
function loadOffer() {
  return loadModelOffer(
    { modelRegistry, aiResidency: { isPinned: async () => residencyPinned }, canRunModel: () => true },
    ctx.workspaceId
  )
}

/** The `start_subagent` tool as `server.ts` binds it, for one stream and one invoking user. */
async function toolForStream(parentStreamId: string, createdBy: string = ctx.owner) {
  const allowedModels = resolveSubagentModels({
    workspaceSettings: await workspaceSettingsService.getSettings(ctx.workspaceId),
    userPreferences: await userPreferencesService.getPreferences(ctx.workspaceId, createdBy),
    isOffered: await loadOffer(),
  })
  return createStartSubagentTool({
    allowedModels,
    delegateToModel: ({ model, title, brief }) =>
      startSubagent(
        {
          subagentService,
          loadModelOffer: loadOffer,
          loadWorkspaceSettings: (workspaceId) => workspaceSettingsService.getSettings(workspaceId),
          loadUserPreferences: ({ workspaceId, userId }) => userPreferencesService.getPreferences(workspaceId, userId),
        },
        { ...createParams(ctx, parentStreamId, { model, title, createdBy }), brief }
      ),
  })
}

function parse(output: string) {
  return JSON.parse(output) as Record<string, unknown>
}

const input = { title: "Second opinion", brief: "Here is everything you need to answer." }

/** Rows the `active` unique index would see for this conversation surface. */
async function activeRunCount(scopeStreamId: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM subagent_runs WHERE scope_stream_id = $1 AND status = 'active'`,
    [scopeStreamId]
  )
  return Number(rows[0].count)
}

describe("governed model set", () => {
  test("an off-policy model is refused with the set to choose from, and opens nothing", async () => {
    const channel = await ctx.createChannel({ slug: "allowlist-refused" })
    const tool = await toolForStream(channel.id)

    const result = await tool.config.execute({ ...input, model: OFF_POLICY_MODEL }, EXEC_OPTS)

    expect(parse(result.output)).toMatchObject({ ok: false, allowedModels: DEFAULT_SUBAGENT_MODELS })
    expect(await activeRunCount(channel.id)).toBe(0)
    expect(
      await StreamEventRepository.list(pool, ctx.workspaceId, channel.id, { types: ["subagent:created"] })
    ).toHaveLength(0)
  })
})

describe("workspace override", () => {
  test("an admin's set replaces the default in both directions", async () => {
    const settings = await workspaceSettingsService.updateSettings(ctx.workspaceId, {
      subagentModels: [OFF_POLICY_MODEL],
    })
    expect(settings.subagentModels).toEqual([OFF_POLICY_MODEL])

    try {
      const allowedChannel = await ctx.createChannel({ slug: "override-allowed" })
      const allowed = await (
        await toolForStream(allowedChannel.id)
      ).config.execute({ ...input, model: OFF_POLICY_MODEL }, EXEC_OPTS)
      expect(parse(allowed.output)).toMatchObject({ ok: true, model: OFF_POLICY_MODEL })

      const refusedChannel = await ctx.createChannel({ slug: "override-refused" })
      const refused = await (
        await toolForStream(refusedChannel.id)
      ).config.execute({ ...input, model: DEFAULT_SUBAGENT_MODELS[0] }, EXEC_OPTS)
      expect(parse(refused.output)).toMatchObject({ ok: false, allowedModels: [OFF_POLICY_MODEL] })
    } finally {
      await workspaceSettingsService.updateSettings(ctx.workspaceId, { subagentModels: DEFAULT_SUBAGENT_MODELS })
    }

    expect((await workspaceSettingsService.getSettings(ctx.workspaceId)).subagentModels).toEqual(
      DEFAULT_SUBAGENT_MODELS
    )
  })

  test("a single-region model the workspace ticked is delegable until the workspace pins AI residency", async () => {
    await workspaceSettingsService.updateSettings(ctx.workspaceId, {
      subagentModels: [DEFAULT_SUBAGENT_MODELS[0], SINGLE_REGION_MODEL],
    })

    try {
      const open = await ctx.createChannel({ slug: "allowlist-unpinned" })
      const delegated = await (
        await toolForStream(open.id)
      ).config.execute({ ...input, model: SINGLE_REGION_MODEL }, EXEC_OPTS)

      residencyPinned = true
      const pinned = await ctx.createChannel({ slug: "allowlist-pinned" })
      const refused = await (
        await toolForStream(pinned.id)
      ).config.execute({ ...input, model: SINGLE_REGION_MODEL }, EXEC_OPTS)

      expect({ delegated: parse(delegated.output), refused: parse(refused.output) }).toMatchObject({
        delegated: { ok: true, model: SINGLE_REGION_MODEL },
        refused: { ok: false, allowedModels: [DEFAULT_SUBAGENT_MODELS[0]] },
      })
      expect(await activeRunCount(pinned.id)).toBe(0)
    } finally {
      residencyPinned = false
      await workspaceSettingsService.updateSettings(ctx.workspaceId, { subagentModels: DEFAULT_SUBAGENT_MODELS })
    }
  })
})

describe("user subset", () => {
  /** Reset the user to "no personal narrowing" — an empty list is the default, so no row survives. */
  async function clearUserSubset(userId: string) {
    await userPreferencesService.updatePreferences(ctx.workspaceId, userId, { subagentModels: [] })
  }

  test("a user cannot widen past the workspace — a model it withheld stays refused", async () => {
    await userPreferencesService.updatePreferences(ctx.workspaceId, ctx.member, {
      subagentModels: [OFF_POLICY_MODEL, DEFAULT_SUBAGENT_MODELS[0]],
    })

    try {
      const channel = await ctx.createChannel({ slug: "subset-no-widening" })
      const result = await (
        await toolForStream(channel.id, ctx.member)
      ).config.execute({ ...input, model: OFF_POLICY_MODEL }, EXEC_OPTS)

      expect(parse(result.output)).toMatchObject({ ok: false, allowedModels: [DEFAULT_SUBAGENT_MODELS[0]] })
      expect(await activeRunCount(channel.id)).toBe(0)
    } finally {
      await clearUserSubset(ctx.member)
    }
  })

  test("a subset set after the turn was built still binds at execution", async () => {
    const channel = await ctx.createChannel({ slug: "subset-midturn" })
    // Built while the user allowed everything the workspace does.
    const tool = await toolForStream(channel.id, ctx.member)

    await userPreferencesService.updatePreferences(ctx.workspaceId, ctx.member, {
      subagentModels: [DEFAULT_SUBAGENT_MODELS[1]],
    })

    try {
      const result = await tool.config.execute({ ...input, model: DEFAULT_SUBAGENT_MODELS[0] }, EXEC_OPTS)

      expect(parse(result.output)).toMatchObject({ ok: false, allowedModels: [DEFAULT_SUBAGENT_MODELS[1]] })
      expect(await activeRunCount(channel.id)).toBe(0)
    } finally {
      await clearUserSubset(ctx.member)
    }
  })
})
