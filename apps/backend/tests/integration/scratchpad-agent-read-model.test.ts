import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import {
  AGENT_MODEL_MAX_LENGTH,
  BotTraits,
  WORKSPACE_PERMISSION_SCOPES,
  type BotRuntimePresenceSummary,
  type BotSessionStarter,
  type Stream,
  type UserPreferences,
} from "@threahq/types"
import {
  botApiPost,
  createBot,
  createBotKey,
  createWorkspace,
  getBootstrap,
  getWorkspaceBootstrap,
  joinWorkspace,
  loginAs,
  TestClient,
  webApi,
} from "../client"
import { createTestServerPool } from "./setup"
import { STARTER_CAPABILITIES } from "./session-starter-support"

const runId = Math.random().toString(36).slice(2, 8)
let personCount = 0

describe("a scratchpad agent's read model", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function person(label: string) {
    personCount += 1
    const client = new TestClient()
    await loginAs(client, `${label}-${personCount}-${runId}@test.com`, `${label} ${personCount}`)
    return client
  }

  async function agentBot(client: TestClient, workspaceId: string, traits: string[] = [BotTraits.ACTIVE_SCRATCHPAD]) {
    const bot = await createBot(client, workspaceId, {
      type: "personal",
      name: `Desk ${runId}`,
      slug: `desk-${crypto.randomUUID().slice(0, 8)}`,
      traits,
    })
    return bot.id
  }

  async function newOwner() {
    const owner = await person("owner")
    const workspaceId = (await createWorkspace(owner, `Agents ${runId}`)).id
    return { owner, workspaceId, bot: await agentBot(owner, workspaceId) }
  }

  async function runtimeKey(owner: TestClient, workspaceId: string, botId: string) {
    return createBotKey(owner, workspaceId, botId, [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE])
  }

  const postStarter = (
    owner: TestClient,
    workspaceId: string,
    key: string,
    body: { status?: string; capabilities?: object } = {}
  ) =>
    botApiPost(owner, workspaceId, "/bot-runtime/presence", key, {
      runtimeKind: "t3code",
      instanceId: "starter-desk",
      status: "available",
      acceptingInvocations: false,
      capabilities: STARTER_CAPABILITIES,
      ...body,
    })

  async function reads(owner: TestClient, workspaceId: string, streamId: string) {
    const detail = await owner.get<{ stream: Stream }>(`/api/workspaces/${workspaceId}/streams/${streamId}`)
    const bootstrap = await getBootstrap(owner, workspaceId, streamId)
    const listed = (await getWorkspaceBootstrap(owner, workspaceId)).streams.find((stream) => stream.id === streamId)
    return {
      detail: detail.data.stream.agentBotId,
      bootstrap: (bootstrap.stream as unknown as Stream).agentBotId,
      workspace: (listed as unknown as Stream | undefined)?.agentBotId,
    }
  }

  async function agentEvents(streamId: string): Promise<Array<string | null>> {
    const { rows } = await pool.query<{ agent: string | null }>(
      `SELECT payload->'stream'->>'agentBotId' AS agent FROM outbox
       WHERE event_type = 'stream:updated' AND payload->>'streamId' = $1 AND payload->'stream' ? 'agentBotId'
       ORDER BY id`,
      [streamId]
    )
    return rows.map((row) => row.agent)
  }

  test("should carry the agent bot on every read and emit it once per change when the owner sets, switches and clears it", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const next = await agentBot(owner, workspaceId)
    const base = `/api/workspaces/${workspaceId}/streams`

    const created = await owner.post<{ stream: Stream }>(base, {
      type: "scratchpad",
      displayName: "Plan the week",
      agentBotId: bot,
    })
    const root = created.data.stream.id
    const afterCreate = await reads(owner, workspaceId, root)
    const switched = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: next })
    const afterSwitch = await reads(owner, workspaceId, root)
    const repeated = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: next })
    const cleared = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: null })
    const afterClear = await reads(owner, workspaceId, root)
    await owner.put(`${base}/${root}/agent`, { botId: bot })
    const companionOn = await owner.patch<{ stream: Stream }>(`${base}/${root}/companion`, { companionMode: "on" })
    const afterCompanion = await reads(owner, workspaceId, root)

    expect({
      answers: [created, switched, repeated, cleared, companionOn].map((answer) => answer.data.stream.agentBotId),
      afterCreate,
      afterSwitch,
      afterClear,
      afterCompanion,
      events: await agentEvents(root),
    }).toEqual({
      answers: [bot, next, next, null, null],
      afterCreate: { detail: bot, bootstrap: bot, workspace: bot },
      afterSwitch: { detail: next, bootstrap: next, workspace: next },
      afterClear: { detail: null, bootstrap: null, workspace: null },
      afterCompanion: { detail: null, bootstrap: null, workspace: null },
      events: [bot, next, null, bot, null],
    })
  })

  test("should carry the picked model with its agent on every read and emit it once per change", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const next = await agentBot(owner, workspaceId)
    const base = `/api/workspaces/${workspaceId}/streams`
    const agentOf = (stream: Stream | undefined) => ({ bot: stream?.agentBotId, model: stream?.agentModel })
    const modelReads = async (root: string) => ({
      detail: agentOf((await owner.get<{ stream: Stream }>(`${base}/${root}`)).data.stream),
      bootstrap: agentOf((await getBootstrap(owner, workspaceId, root)).stream as unknown as Stream),
      workspace: agentOf(
        (await getWorkspaceBootstrap(owner, workspaceId)).streams.find(
          (stream) => stream.id === root
        ) as unknown as Stream
      ),
    })

    const created = await owner.post<{ stream: Stream }>(base, {
      type: "scratchpad",
      displayName: "Pick a model",
      agentBotId: bot,
      agentModel: "opus",
    })
    const root = created.data.stream.id
    const afterCreate = await modelReads(root)
    const changed = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: bot, model: "sonnet" })
    const afterChange = await modelReads(root)
    const repeated = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: bot, model: "sonnet" })
    const switched = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: next })
    const afterSwitch = await modelReads(root)
    await owner.put(`${base}/${root}/agent`, { botId: next, model: "haiku" })
    const cleared = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: null })
    const afterClear = await modelReads(root)
    const { rows: events } = await pool.query<{ bot: string | null; model: string | null }>(
      `SELECT payload->'stream'->>'agentBotId' AS bot, payload->'stream'->>'agentModel' AS model FROM outbox
       WHERE event_type = 'stream:updated' AND payload->>'streamId' = $1 AND payload->'stream' ? 'agentModel'
       ORDER BY id`,
      [root]
    )

    const everywhere = (bot: string | null, model: string | null) => ({
      detail: { bot, model },
      bootstrap: { bot, model },
      workspace: { bot, model },
    })
    expect({
      answers: [created, changed, repeated, switched, cleared].map((answer) => agentOf(answer.data.stream)),
      afterCreate,
      afterChange,
      afterSwitch,
      afterClear,
      events,
    }).toEqual({
      answers: [
        { bot, model: "opus" },
        { bot, model: "sonnet" },
        { bot, model: "sonnet" },
        { bot: next, model: null },
        { bot: null, model: null },
      ],
      afterCreate: everywhere(bot, "opus"),
      afterChange: everywhere(bot, "sonnet"),
      afterSwitch: everywhere(next, null),
      afterClear: everywhere(null, null),
      events: [
        { bot, model: "opus" },
        { bot, model: "sonnet" },
        { bot: next, model: null },
        { bot: next, model: "haiku" },
        { bot: null, model: null },
      ],
    })
  })

  test("should treat an assignment without a model as no pick, keep the pick on a create retry and clear it with the companion", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const base = `/api/workspaces/${workspaceId}/streams`
    const draftId = `draft_${crypto.randomUUID().replaceAll("-", "")}`
    const create = (body: Record<string, string>) =>
      owner.post<{ stream: Stream }>(base, { type: "scratchpad", displayName: "Retry me", agentBotId: bot, ...body })
    const agentOf = (stream: Stream) => ({ bot: stream.agentBotId, model: stream.agentModel })

    const withoutModel = await create({})
    const created = await create({ draftId, agentModel: "opus" })
    const retried = await create({ draftId, agentModel: "sonnet" })
    const root = created.data.stream.id
    const sameBot = await owner.put<{ stream: Stream }>(`${base}/${root}/agent`, { botId: bot })
    await owner.put(`${base}/${root}/agent`, { botId: bot, model: "haiku" })
    const companionOn = await owner.patch<{ stream: Stream }>(`${base}/${root}/companion`, { companionMode: "on" })
    const detail = await owner.get<{ stream: Stream }>(`${base}/${root}`)
    const { rows: events } = await pool.query<{ bot: string | null; model: string | null }>(
      `SELECT payload->'stream'->>'agentBotId' AS bot, payload->'stream'->>'agentModel' AS model FROM outbox
       WHERE event_type = 'stream:updated' AND payload->>'streamId' = $1 AND payload->'stream' ? 'agentModel'
       ORDER BY id`,
      [root]
    )

    expect({
      withoutModel: agentOf(withoutModel.data.stream),
      created: agentOf(created.data.stream),
      retried: [retried.data.stream.id, agentOf(retried.data.stream)],
      sameBot: agentOf(sameBot.data.stream),
      companionOn: agentOf(companionOn.data.stream),
      detail: agentOf(detail.data.stream),
      events,
    }).toEqual({
      withoutModel: { bot, model: null },
      created: { bot, model: "opus" },
      retried: [root, { bot, model: "opus" }],
      sameBot: { bot, model: null },
      companionOn: { bot: null, model: null },
      detail: { bot: null, model: null },
      events: [
        { bot, model: "opus" },
        { bot, model: null },
        { bot, model: "haiku" },
        { bot: null, model: null },
      ],
    })
  })

  test("should refuse a model that is not one printable token of at most the maximum length", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const base = `/api/workspaces/${workspaceId}/streams`
    const status = async (agentModel: unknown) =>
      (await owner.post(base, { type: "scratchpad", displayName: "Model check", agentBotId: bot, agentModel })).status

    expect({
      empty: await status(""),
      blank: await status("   "),
      newline: await status("opus\n--dangerously-skip-permissions"),
      control: await status("opus\u0007"),
      tooLong: await status("m".repeat(AGENT_MODEL_MAX_LENGTH + 1)),
      notString: await status(42),
      longest: await status("m".repeat(AGENT_MODEL_MAX_LENGTH)),
      t3: await status("claudeAgent::claude-opus-5-5"),
      claudeAlias: await status("sonnet[1m]"),
      pi: await status("openrouter/some-org/some-model:free"),
      onChannel: (await owner.post(base, { type: "channel", slug: `ch-${runId}`, agentBotId: bot, agentModel: "opus" }))
        .status,
    }).toEqual({
      empty: 400,
      blank: 400,
      newline: 400,
      control: 400,
      tooLong: 400,
      notString: 400,
      longest: 201,
      t3: 201,
      claudeAlias: 201,
      pi: 201,
      onChannel: 400,
    })
  })

  test("should refuse a model without a bot on create, on set agent and as a preference", async () => {
    const { owner, workspaceId } = await newOwner()
    const base = `/api/workspaces/${workspaceId}/streams`
    const pad = await owner.post<{ stream: Stream }>(base, { type: "scratchpad", displayName: "No agent" })
    const outcome = (answer: { status: number; data: { code?: string } }) => ({
      status: answer.status,
      code: answer.data.code,
    })

    expect({
      create: outcome(
        await owner.post<{ code?: string }>(base, { type: "scratchpad", displayName: "x", agentModel: "opus" })
      ),
      setAgent: outcome(
        await owner.put<{ code?: string }>(`${base}/${pad.data.stream.id}/agent`, { botId: null, model: "opus" })
      ),
      preference: outcome(
        await owner.patch<{ code?: string }>(`/api/workspaces/${workspaceId}/preferences`, {
          defaultAgentModel: "opus",
        })
      ),
      clearingBotWithModel: outcome(
        await owner.patch<{ code?: string }>(`/api/workspaces/${workspaceId}/preferences`, {
          defaultAgentBotId: null,
          defaultAgentModel: "opus",
        })
      ),
    }).toEqual({
      create: { status: 400, code: "VALIDATION_ERROR" },
      setAgent: { status: 400, code: "VALIDATION_ERROR" },
      preference: { status: 400, code: "AGENT_MODEL_WITHOUT_BOT" },
      clearingBotWithModel: { status: 400, code: "AGENT_MODEL_WITHOUT_BOT" },
    })
  })

  test("should take a default model only together with its bot and clear it whenever the bot is written without one", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const next = await agentBot(owner, workspaceId)
    const path = `/api/workspaces/${workspaceId}/preferences`
    const write = async (body: Record<string, string | null>) => {
      const { preferences } = (await owner.patch<{ preferences: UserPreferences }>(path, body)).data
      return [preferences.defaultAgentBotId, preferences.defaultAgentModel]
    }

    const both = await write({ defaultAgentBotId: bot, defaultAgentModel: "opus" })
    const bootstrapped = (
      (await getWorkspaceBootstrap(owner, workspaceId)) as unknown as { userPreferences: UserPreferences }
    ).userPreferences.defaultAgentModel
    const modelOnly = (await owner.patch<{ code?: string }>(path, { defaultAgentModel: "sonnet" })).data.code
    const unrelated = [await write({ lastAgentBotId: next }), await write({ theme: "dark" })]
    const otherBot = await write({ defaultAgentBotId: next })
    const noBot = await write({ defaultAgentBotId: null })

    expect({ both, bootstrapped, modelOnly, unrelated, otherBot, noBot }).toEqual({
      both: [bot, "opus"],
      bootstrapped: "opus",
      modelOnly: "AGENT_MODEL_WITHOUT_BOT",
      unrelated: [
        [bot, "opus"],
        [bot, "opus"],
      ],
      otherBot: [next, null],
      noBot: [null, null],
    })
  })

  test("should emit one stream update carrying the agent and the companion turned off when a bot replaces the companion", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const base = `/api/workspaces/${workspaceId}/streams`
    const created = await owner.post<{ stream: Stream }>(base, {
      type: "scratchpad",
      displayName: "Companion first",
      companionMode: "on",
    })
    const root = created.data.stream.id

    await owner.put(`${base}/${root}/agent`, { botId: bot })
    const { rows } = await pool.query<{ agent: string | null; companion: string; memory: string }>(
      `SELECT payload->'stream'->>'agentBotId' AS agent, payload->'stream'->>'companionMode' AS companion,
              payload->'stream'->>'memoryMode' AS memory
       FROM outbox WHERE event_type = 'stream:updated' AND payload->>'streamId' = $1 ORDER BY id`,
      [root]
    )
    const listed = await owner.get<{ streams: Stream[] }>(`${base}?stream_type=scratchpad`)

    expect({
      createdCompanion: created.data.stream.companionMode,
      events: rows,
      listed: listed.data.streams.find((stream) => stream.id === root)?.agentBotId,
    }).toEqual({
      createdCompanion: "on",
      events: [{ agent: bot, companion: "off", memory: "off" }],
      listed: bot,
    })
  })

  test("should read the connector's bot as the agent and its session's presence over a newer starter heartbeat", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const key = await runtimeKey(owner, workspaceId, bot)
    const session = await botApiPost<{ data: { rootStreamId: string } }>(
      owner,
      workspaceId,
      "/bot-runtime/sessions",
      key,
      {
        runtimeKind: "t3code",
        instanceId: `session-${runId}`,
        runtimeSessionId: `rs-${runId}`,
        displayName: "Desk session",
      }
    )
    const root = session.data.data.rootStreamId
    await postStarter(owner, workspaceId, key)

    const bootstrap = (await getBootstrap(owner, workspaceId, root)) as unknown as {
      botRuntimePresence: Record<string, { instanceId: string } | null>
    }

    expect({
      reads: await reads(owner, workspaceId, root),
      events: await agentEvents(root),
      presence: bootstrap.botRuntimePresence[bot]?.instanceId,
    }).toEqual({
      reads: { detail: bot, bootstrap: bot, workspace: bot },
      events: [bot],
      presence: `session-${runId}`,
    })
  })

  test("should read what a session runs now from its presence, and nothing for a value that is not one bounded token", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const key = await runtimeKey(owner, workspaceId, bot)
    const session = {
      runtimeKind: "t3code",
      instanceId: `session-${runId}`,
      runtimeSessionId: `rs-${runId}`,
    }
    const created = await botApiPost<{ data: { rootStreamId: string } }>(
      owner,
      workspaceId,
      "/bot-runtime/sessions",
      key,
      { ...session, displayName: "Desk session" }
    )
    const root = created.data.data.rootStreamId
    const presence = async (capabilities: object) => {
      await botApiPost(owner, workspaceId, "/bot-runtime/presence", key, {
        ...session,
        status: "available",
        acceptingInvocations: true,
        capabilities,
      })
      const bootstrap = (await getBootstrap(owner, workspaceId, root)) as unknown as {
        botRuntimePresence: Record<string, BotRuntimePresenceSummary | null>
      }
      const summary = bootstrap.botRuntimePresence[bot]
      return { currentModel: summary?.currentModel, currentThinkingLevel: summary?.currentThinkingLevel }
    }

    expect({
      known: await presence({ currentModel: "provider::model-a", currentThinkingLevel: "high" }),
      unbounded: await presence({ currentModel: "x".repeat(AGENT_MODEL_MAX_LENGTH + 1), currentThinkingLevel: 3 }),
      unknown: await presence({}),
    }).toEqual({
      known: { currentModel: "provider::model-a", currentThinkingLevel: "high" },
      unbounded: { currentModel: null, currentThinkingLevel: null },
      unknown: { currentModel: null, currentThinkingLevel: null },
    })
  })

  test("should name to its owner the bots that answer only through a session, whether or not they can start one now", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const member = await person("member")
    await joinWorkspace(member, workspaceId)
    const key = await runtimeKey(owner, workspaceId, bot)
    const sessionOnly = async (client: TestClient) =>
      ((await getWorkspaceBootstrap(client, workspaceId)) as unknown as { sessionOnlyBotIds: string[] })
        .sessionOnlyBotIds

    const neverRan = await sessionOnly(owner)
    await postStarter(owner, workspaceId, key, { status: "offline" })
    const starterOffline = await sessionOnly(owner)
    const memberView = await sessionOnly(member)
    await botApiPost(owner, workspaceId, "/bot-runtime/presence", key, {
      runtimeKind: "custom",
      instanceId: `custom-${runId}`,
      status: "available",
      acceptingInvocations: true,
      capabilities: {},
    })

    expect({ neverRan, starterOffline, memberView, customRuntime: await sessionOnly(owner) }).toEqual({
      neverRan: [],
      starterOffline: [bot],
      memberView: [],
      customRuntime: [],
    })
  })

  test("should list a fresh starter to its owner only, with the model suggestions that can be picked and its commands, until it goes offline", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const member = await person("member")
    await joinWorkspace(member, workspaceId)
    const key = await runtimeKey(owner, workspaceId, bot)
    const modelSuggestions = [{ value: "sonnet", label: "Sonnet", description: "Balanced", provider: "Claude" }]
    const starters = async (client: TestClient) =>
      ((await getWorkspaceBootstrap(client, workspaceId)) as unknown as { sessionStarters: BotSessionStarter[] })
        .sessionStarters

    const before = await starters(owner)
    await postStarter(owner, workspaceId, key, {
      capabilities: {
        ...STARTER_CAPABILITIES,
        modelSuggestions: [...modelSuggestions, { value: "two words" }],
        sessionControlCommands: ["model"],
        startModel: "sonnet",
        startThinkingLevel: "two words",
      },
    })
    const online = await starters(owner)
    const memberView = await starters(member)
    await postStarter(owner, workspaceId, key, { status: "offline" })

    expect({ before, online, memberView, offline: await starters(owner) }).toEqual({
      before: [],
      online: [
        {
          botId: bot,
          runtimeKind: "t3code",
          lastSeenAt: expect.any(String),
          modelSuggestions,
          commands: [
            expect.objectContaining({
              name: "model",
              kind: "bot-runtime",
              args: [
                expect.objectContaining({ name: "model", suggestions: [...modelSuggestions, { value: "two words" }] }),
              ],
            }),
          ],
          startModel: "sonnet",
          startThinkingLevel: null,
        },
      ],
      memberView: [],
      offline: [],
    })
  })

  test("should accept the owner's own agent bots as preferences and refuse bots they may not use", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const stranger = await person("stranger")
    await joinWorkspace(stranger, workspaceId)
    const archived = await agentBot(owner, workspaceId)
    await webApi(owner, "POST", workspaceId, `/bots/${archived}/archive`)
    const shared = await createBot(owner, workspaceId, {
      type: "shared",
      name: `Shared ${runId}`,
      slug: `shared-${crypto.randomUUID().slice(0, 8)}`,
      traits: [BotTraits.ACTIVE_SCRATCHPAD],
    })
    const path = `/api/workspaces/${workspaceId}/preferences`
    const refused = async (body: Record<string, string>) => {
      const { status, data } = await owner.patch<{ code?: string }>(path, body)
      return { status, code: data.code }
    }

    const saved = await owner.patch<{ preferences: UserPreferences }>(path, {
      defaultAgentBotId: bot,
      lastAgentBotId: bot,
    })
    const bootstrapped = (await getWorkspaceBootstrap(owner, workspaceId)) as unknown as {
      userPreferences: UserPreferences
    }
    const refusals = {
      othersBot: await refused({ defaultAgentBotId: await agentBot(stranger, workspaceId) }),
      sharedBot: await refused({ lastAgentBotId: shared.id }),
      archivedBot: await refused({ defaultAgentBotId: archived }),
      noTrait: await refused({ lastAgentBotId: await agentBot(owner, workspaceId, []) }),
    }
    const kept = (await owner.get<{ preferences: UserPreferences }>(path)).data.preferences
    const clearedAnswer = await owner.patch<{ preferences: UserPreferences }>(path, {
      defaultAgentBotId: null,
      lastAgentBotId: null,
    })

    const pick = (preferences: UserPreferences) => [preferences.defaultAgentBotId, preferences.lastAgentBotId]
    expect({
      saved: pick(saved.data.preferences),
      bootstrapped: pick(bootstrapped.userPreferences),
      refusals,
      kept: pick(kept),
      cleared: pick(clearedAnswer.data.preferences),
    }).toEqual({
      saved: [bot, bot],
      bootstrapped: [bot, bot],
      refusals: {
        othersBot: { status: 404, code: "AGENT_BOT_NOT_FOUND" },
        sharedBot: { status: 400, code: "AGENT_BOT_NOT_PERSONAL" },
        archivedBot: { status: 404, code: "AGENT_BOT_NOT_FOUND" },
        noTrait: { status: 400, code: "AGENT_BOT_NOT_SCRATCHPAD_CAPABLE" },
      },
      kept: [bot, bot],
      cleared: [null, null],
    })
  })
})
