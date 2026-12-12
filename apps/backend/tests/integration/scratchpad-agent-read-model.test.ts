import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import {
  BotTraits,
  WORKSPACE_PERMISSION_SCOPES,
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
} from "../client"
import { createTestServerPool } from "./setup"

const runId = Math.random().toString(36).slice(2, 8)
let personCount = 0

const STARTER_CAPABILITIES = { supervisorHeld: true, sessionStarter: true }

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

  test("should list a fresh starter to its owner only, with its model suggestions, until it goes offline", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const member = await person("member")
    await joinWorkspace(member, workspaceId)
    const key = await runtimeKey(owner, workspaceId, bot)
    const modelSuggestions = [{ value: "sonnet", label: "Sonnet" }]
    const starters = async (client: TestClient) =>
      ((await getWorkspaceBootstrap(client, workspaceId)) as unknown as { sessionStarters: BotSessionStarter[] })
        .sessionStarters

    const before = await starters(owner)
    await postStarter(owner, workspaceId, key, { capabilities: { ...STARTER_CAPABILITIES, modelSuggestions } })
    const online = await starters(owner)
    const memberView = await starters(member)
    await postStarter(owner, workspaceId, key, { status: "offline" })

    expect({ before, online, memberView, offline: await starters(owner) }).toEqual({
      before: [],
      online: [{ botId: bot, runtimeKind: "t3code", lastSeenAt: expect.any(String), modelSuggestions }],
      memberView: [],
      offline: [],
    })
  })

  test("should accept the owner's own agent bots as preferences and refuse bots they may not use", async () => {
    const { owner, workspaceId, bot } = await newOwner()
    const stranger = await person("stranger")
    await joinWorkspace(stranger, workspaceId)
    const archived = await agentBot(owner, workspaceId)
    await owner.post(`/api/workspaces/${workspaceId}/bots/${archived}/archive`)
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
