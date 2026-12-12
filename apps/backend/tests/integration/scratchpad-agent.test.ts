import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthorTypes, CompanionModes, MemoryModes } from "@threahq/types"
import { CompanionHandler } from "../../src/features/agents/companion-outbox-handler"
import { BotChannelAccessRepository } from "../../src/features/api-keys"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { EventService } from "../../src/features/messaging"
import { BotRepository } from "../../src/features/public-api"
import { StreamMemberRepository, StreamService } from "../../src/features/streams"
import { createStreamHandlers } from "../../src/features/streams/handlers"
import { streamId, workspaceId } from "../../src/lib/id"
import type { OutboxEvent } from "../../src/lib/outbox"
import type { ThreaQueueManager } from "../../src/lib/queue"
import { addTestMember, refusal, setupIsolatedTestDatabase, testContentJson } from "./setup"
import { sessionStarterHarness } from "./session-starter-support"

class TestCompanionHandler extends CompanionHandler {
  process(event: OutboxEvent): Promise<void> {
    return this.processEvent(event)
  }
}

describe("a scratchpad's bot agent", () => {
  let pool: Pool
  let cleanup: () => Promise<void>
  let harness: ReturnType<typeof sessionStarterHarness>
  let handlers: ReturnType<typeof createStreamHandlers>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("scratchpad_agent")
    pool = isolated.pool
    cleanup = isolated.cleanup
    harness = sessionStarterHarness(pool)
    handlers = createStreamHandlers({
      pool,
      streamService: new StreamService(pool),
      eventService: new EventService(pool),
      botRuntimeService: harness.service,
    } as unknown as Parameters<typeof createStreamHandlers>[0])
  }, 30_000)

  afterAll(async () => {
    await cleanup?.()
  }, 30_000)

  type Handler = (req: Request, res: Response) => Promise<unknown>

  async function call(
    handler: Handler,
    input: { workspace: string; userId: string; streamId?: string; body: unknown }
  ): Promise<{ stream: { id: string; companionMode: string; memoryMode: string } }> {
    let payload: unknown
    const res = {} as Response
    res.status = (() => res) as Response["status"]
    res.json = ((body: unknown) => {
      payload = body
      return res
    }) as Response["json"]
    await handler(
      {
        user: { id: input.userId },
        workspaceId: input.workspace,
        params: { streamId: input.streamId },
        body: input.body,
      } as unknown as Request,
      res
    )
    return payload as Awaited<ReturnType<typeof call>>
  }

  async function seedBot(
    workspace: string,
    owner: string | null,
    overrides: { traits?: string[]; type?: "personal" | "shared" } = {}
  ) {
    const bot = `bot_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`
    await BotRepository.create(pool, {
      id: bot,
      workspaceId: workspace,
      type: overrides.type ?? "personal",
      ownerUserId: owner,
      traits: overrides.traits ?? ["active-scratchpad"],
      slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
      name: "Desk agent",
    })
    return bot
  }

  async function seedOwner() {
    const workspace = workspaceId()
    const owner = (await addTestMember(pool, workspace, `workos-${crypto.randomUUID()}`)).id
    return { workspace, owner, bot: await seedBot(workspace, owner) }
  }

  const createScratchpad = (
    who: { workspace: string; owner: string },
    body: { agentBotId?: string; draftId?: string } = {}
  ) =>
    call(handlers.create, {
      workspace: who.workspace,
      userId: who.owner,
      body: { type: "scratchpad", displayName: "Plan the week", ...body },
    })

  const setAgent = (
    who: { workspace: string; owner: string },
    root: string,
    botId: string | null,
    userId = who.owner
  ) => call(handlers.setAgent, { workspace: who.workspace, userId, streamId: root, body: { botId } })

  async function activeActor(workspace: string, root: string) {
    const { rows } = await pool.query<{ actor_type: string; actor_id: string }>(
      "SELECT actor_type, actor_id FROM stream_active_actors WHERE workspace_id = $1 AND root_stream_id = $2",
      [workspace, root]
    )
    return rows[0] ?? null
  }

  async function linkStatus(linkId: string) {
    const { rows } = await pool.query<{ status: string }>(
      "SELECT status FROM bot_runtime_session_links WHERE id = $1",
      [linkId]
    )
    return rows[0]?.status
  }

  async function waitForRelationWaiter(relation: string) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await pool.query<{ waiting: number }>(
        `SELECT COUNT(*)::int AS waiting FROM pg_locks
         WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND relation = $1::regclass AND NOT granted`,
        [relation]
      )
      if (rows[0]!.waiting > 0) return
      await Bun.sleep(25)
    }
    throw new Error(`nothing queued behind the ${relation} gate`)
  }

  async function seedAgentScratchpadWithQueuedTurn() {
    const who = await seedOwner()
    const { stream } = await createScratchpad(who, { agentBotId: who.bot })
    const pad = { workspace: who.workspace, root: stream.id, owner: who.owner, bot: who.bot }
    await harness.postStarter(pad)
    await harness.sendMessage(pad, "draft the release notes")
    return { ...who, pad, link: (await harness.activeRootLink(pad))! }
  }

  test("should create the scratchpad with the bot as its agent and the companion and memory off, once per draft", async () => {
    const who = await seedOwner()
    const draftId = `draft_${crypto.randomUUID().replaceAll("-", "")}`

    const first = await createScratchpad(who, { agentBotId: who.bot, draftId })
    const again = await createScratchpad(who, { agentBotId: who.bot, draftId })

    expect({
      companionMode: first.stream.companionMode,
      memoryMode: first.stream.memoryMode,
      again: again.stream.id,
      actor: await activeActor(who.workspace, first.stream.id),
      granted: await BotChannelAccessRepository.hasGrant(pool, who.workspace, who.bot, first.stream.id),
    }).toEqual({
      companionMode: CompanionModes.OFF,
      memoryMode: MemoryModes.OFF,
      again: first.stream.id,
      actor: { actor_type: "bot", actor_id: who.bot },
      granted: true,
    })
  })

  test("should link the agent's session and queue the turn on it when the owner sends the first message", async () => {
    const { pad, link } = await seedAgentScratchpadWithQueuedTurn()

    expect({ link, invocations: await harness.invocations(pad) }).toEqual({
      link: expect.objectContaining({ status: "active", metadata: { starterInstanceId: expect.any(String) } }),
      invocations: [
        expect.objectContaining({
          status: "pending",
          target_instance_id: link.instanceId,
          target_runtime_session_id: link.runtimeSessionId,
        }),
      ],
    })
  })

  test("should dispatch no companion job for a message once a bot is the scratchpad's agent", async () => {
    const who = await seedOwner()
    const companion = await call(handlers.create, {
      workspace: who.workspace,
      userId: who.owner,
      body: { type: "scratchpad", displayName: "Talk it through", companionMode: CompanionModes.ON },
    })
    const switched = { workspace: who.workspace, root: companion.stream.id, owner: who.owner, bot: who.bot }
    const created = (await createScratchpad(who, { agentBotId: who.bot })).stream.id
    const send = mock(async () => "queue_1")
    const companionHandler = new TestCompanionHandler(pool, { send } as unknown as ThreaQueueManager)
    const companionJobsFor = async (pad: typeof switched, text: string) => {
      send.mockClear()
      await harness.sendMessage(pad, text)
      const { rows } = await pool.query<{ id: string; event_type: string; payload: unknown; created_at: Date }>(
        "SELECT id, event_type, payload, created_at FROM outbox WHERE event_type = 'message:created' AND payload->>'streamId' = $1 ORDER BY id DESC LIMIT 1",
        [pad.root]
      )
      const row = rows[0]!
      await companionHandler.process({
        id: BigInt(row.id),
        eventType: row.event_type,
        payload: row.payload,
        createdAt: row.created_at,
      } as OutboxEvent)
      return send.mock.calls.length
    }

    const beforeAgent = await companionJobsFor(switched, "what should we plan?")
    await setAgent(who, switched.root, who.bot)

    expect({
      beforeAgent,
      afterAgent: await companionJobsFor(switched, "and now?"),
      createdWithAgent: await companionJobsFor({ ...switched, root: created }, "hello agent"),
    }).toEqual({ beforeAgent: 1, afterAgent: 0, createdWithAgent: 0 })
  })

  test("should end the previous agent's session and cancel its turn when the owner switches the agent", async () => {
    const { pad, link, workspace, owner } = await seedAgentScratchpadWithQueuedTurn()
    const next = await seedBot(workspace, owner)

    await setAgent(pad, pad.root, next)

    expect({
      actor: await activeActor(workspace, pad.root),
      granted: await BotChannelAccessRepository.hasGrant(pool, workspace, next, pad.root),
      previousLink: await linkStatus(link.id),
      turns: (await harness.invocations(pad)).map((row) => [row.status, row.cancellation_reason]),
    }).toEqual({
      actor: { actor_type: "bot", actor_id: next },
      granted: true,
      previousLink: "ended",
      turns: [["cancelled", "routing_changed"]],
    })
  })

  test("should link the new agent's session instead of the previous one when the owner switches the agent while a first message reconciles", async () => {
    const who = await seedOwner()
    const { stream } = await createScratchpad(who, { agentBotId: who.bot })
    const pad = { workspace: who.workspace, root: stream.id, owner: who.owner, bot: who.bot }
    await harness.postStarter(pad)
    const next = await seedBot(who.workspace, who.owner)
    const nextPad = { ...pad, bot: next }
    await harness.postStarter(nextPad, "starter-next")
    const { message } = await new EventService(pool).createMessageForPrincipalReturningConversation(
      { kind: "user", userId: who.owner },
      {
        workspaceId: who.workspace,
        streamId: stream.id,
        authorId: who.owner,
        authorType: AuthorTypes.USER,
        contentJson: testContentJson("race the switch"),
        contentMarkdown: "race the switch",
      }
    )

    const gate = await pool.connect()
    await gate.query("BEGIN")
    await gate.query("LOCK TABLE bot_runtime_instances IN ACCESS EXCLUSIVE MODE")
    const reconciling = harness.service.reconcileInvocationSource({
      workspaceId: who.workspace,
      sourceMessageId: message.id,
    })
    try {
      await waitForRelationWaiter("bot_runtime_instances")
      await setAgent(pad, pad.root, next)
    } finally {
      await gate.query("COMMIT")
      gate.release()
    }
    await reconciling
    const nextLink = await harness.activeRootLink(nextPad)

    expect({
      previousLink: await harness.activeRootLink(pad),
      nextLink,
      targetedTurns: (await harness.invocations(pad))
        .filter((row) => row.target_runtime_session_id !== null && row.status === "pending")
        .map((row) => [row.target_instance_id, row.target_runtime_session_id]),
    }).toEqual({
      previousLink: null,
      nextLink: expect.objectContaining({ status: "active", metadata: { starterInstanceId: "starter-next" } }),
      targetedTurns: [[nextLink?.instanceId, nextLink?.runtimeSessionId]],
    })
  })

  test("should clear the agent and end its session when the owner removes it or turns the companion on", async () => {
    const removed = await seedAgentScratchpadWithQueuedTurn()
    const companion = await seedAgentScratchpadWithQueuedTurn()

    await setAgent(removed.pad, removed.pad.root, null)
    const companionOn = await call(handlers.updateCompanionMode, {
      workspace: companion.workspace,
      userId: companion.owner,
      streamId: companion.pad.root,
      body: { companionMode: CompanionModes.ON },
    })

    for (const { pad, link } of [removed, companion]) {
      const { rows } = await pool.query<{ payload: unknown }>(
        "SELECT payload FROM outbox WHERE event_type = 'bot:active_actor_changed' AND payload->>'rootStreamId' = $1 ORDER BY id DESC LIMIT 1",
        [pad.root]
      )
      expect({
        actor: await activeActor(pad.workspace, pad.root),
        link: await linkStatus(link.id),
        turns: (await harness.invocations(pad)).map((row) => row.status),
        event: rows[0]?.payload,
      }).toEqual({
        actor: null,
        link: "ended",
        turns: ["cancelled"],
        event: expect.objectContaining({
          previousActorType: "bot",
          previousActorId: pad.bot,
          newActorType: null,
          newActorId: null,
          affectedBotIds: [pad.bot],
        }),
      })
    }
    expect(companionOn.stream.companionMode).toBe(CompanionModes.ON)
  })

  test("should refuse a member who is not the owner turning the companion on while a bot answers", async () => {
    const { pad, link, workspace } = await seedAgentScratchpadWithQueuedTurn()
    const member = (await addTestMember(pool, workspace, `workos-${crypto.randomUUID()}`)).id
    await StreamMemberRepository.insert(pool, workspace, pad.root, member)

    const refused = await refusal(
      call(handlers.updateCompanionMode, {
        workspace,
        userId: member,
        streamId: pad.root,
        body: { companionMode: CompanionModes.ON },
      })
    )
    const { rows } = await pool.query<{ companion_mode: string }>("SELECT companion_mode FROM streams WHERE id = $1", [
      pad.root,
    ])

    expect({
      refused,
      companionMode: rows[0]?.companion_mode,
      actor: await activeActor(workspace, pad.root),
      link: await linkStatus(link.id),
      turns: (await harness.invocations(pad)).map((row) => row.status),
    }).toEqual({
      refused: { status: 403, code: "FORBIDDEN" },
      companionMode: CompanionModes.OFF,
      actor: { actor_type: "bot", actor_id: pad.bot },
      link: "active",
      turns: ["pending"],
    })
  })

  test("should let a member who is not the owner turn the companion on when no bot answers", async () => {
    const who = await seedOwner()
    const { stream } = await call(handlers.create, {
      workspace: who.workspace,
      userId: who.owner,
      body: { type: "scratchpad", displayName: "Plan the week", companionMode: CompanionModes.OFF },
    })
    const member = (await addTestMember(pool, who.workspace, `workos-${crypto.randomUUID()}`)).id
    await StreamMemberRepository.insert(pool, who.workspace, stream.id, member)

    const companionOn = await call(handlers.updateCompanionMode, {
      workspace: who.workspace,
      userId: member,
      streamId: stream.id,
      body: { companionMode: CompanionModes.ON },
    })

    expect(companionOn.stream.companionMode).toBe(CompanionModes.ON)
  })

  test("should refuse an agent the caller may not put on the scratchpad", async () => {
    const who = await seedOwner()
    const { stream } = await createScratchpad(who)
    const stranger = (await addTestMember(pool, who.workspace, `workos-${crypto.randomUUID()}`)).id
    const archived = await seedBot(who.workspace, who.owner)
    await BotRepository.archive(pool, archived, who.workspace)

    const refusals = {
      othersBot: await refusal(setAgent(who, stream.id, await seedBot(who.workspace, stranger))),
      sharedBot: await refusal(setAgent(who, stream.id, await seedBot(who.workspace, null, { type: "shared" }))),
      archivedBot: await refusal(setAgent(who, stream.id, archived)),
      noTrait: await refusal(setAgent(who, stream.id, await seedBot(who.workspace, who.owner, { traits: [] }))),
      onCreate: await refusal(
        createScratchpad(who, { agentBotId: await seedBot(who.workspace, who.owner, { traits: [] }) })
      ),
    }

    expect(refusals).toEqual({
      othersBot: { status: 404, code: "AGENT_BOT_NOT_FOUND" },
      sharedBot: { status: 400, code: "AGENT_BOT_NOT_PERSONAL" },
      archivedBot: { status: 404, code: "AGENT_BOT_NOT_FOUND" },
      noTrait: { status: 400, code: "AGENT_BOT_NOT_SCRATCHPAD_CAPABLE" },
      onCreate: { status: 400, code: "AGENT_BOT_NOT_SCRATCHPAD_CAPABLE" },
    })
    expect(await activeActor(who.workspace, stream.id)).toBeNull()
  })

  test("should refuse an agent on a stream that is not the caller's own open, unencrypted root scratchpad", async () => {
    const who = await seedOwner()
    const insert = async (type: string, extra: { parent?: string; archived?: boolean } = {}) => {
      const id = streamId()
      await pool.query(
        `INSERT INTO streams (id, workspace_id, type, visibility, created_by, parent_stream_id, root_stream_id, archived_at)
         VALUES ($1, $2, $3, 'private', $4, $5, $5, $6)`,
        [id, who.workspace, type, who.owner, extra.parent ?? null, extra.archived ? new Date() : null]
      )
      await StreamMemberRepository.insert(pool, who.workspace, id, who.owner)
      return id
    }
    const channel = await insert("channel")
    const pad = await insert("scratchpad")
    const thread = await insert("thread", { parent: pad })
    const archived = await insert("scratchpad", { archived: true })
    const encrypted = await insert("scratchpad")
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: encrypted,
      workspaceId: who.workspace,
      ownerUserId: who.owner,
      ownerUserKeyId: "e2ek_synthetic",
    })
    const member = (await addTestMember(pool, who.workspace, `workos-${crypto.randomUUID()}`)).id
    await StreamMemberRepository.insert(pool, who.workspace, pad, member)

    expect({
      channel: await refusal(setAgent(who, channel, who.bot)),
      thread: await refusal(setAgent(who, thread, who.bot)),
      archived: await refusal(setAgent(who, archived, who.bot)),
      encrypted: await refusal(setAgent(who, encrypted, who.bot)),
      notOwner: await refusal(setAgent(who, pad, who.bot, member)),
      notOwnerClearing: await refusal(setAgent(who, pad, null, member)),
    }).toEqual({
      channel: { status: 400, code: "AGENT_STREAM_NOT_SCRATCHPAD" },
      thread: { status: 400, code: "AGENT_STREAM_NOT_SCRATCHPAD" },
      archived: { status: 409, code: "SCRATCHPAD_ARCHIVED" },
      encrypted: { status: 400, code: "SCRATCHPAD_AGENT_E2E_UNSUPPORTED" },
      notOwner: { status: 403, code: "FORBIDDEN" },
      notOwnerClearing: { status: 403, code: "FORBIDDEN" },
    })
  })
})
