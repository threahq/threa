import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import {
  AuthorTypes,
  CompanionModes,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  MemoryModes,
  type E2eKeyRoll,
  type SealedTurnContext,
} from "@threahq/types"
import { CompanionHandler } from "../../src/features/agents/companion-outbox-handler"
import { BotChannelAccessRepository } from "../../src/features/api-keys"
import { postBotRuntimeNotice } from "../../src/features/bot-runtimes"
import { EventService } from "../../src/features/messaging"
import { BotRepository } from "../../src/features/public-api"
import { StreamMemberRepository, StreamService } from "../../src/features/streams"
import { createStreamHandlers } from "../../src/features/streams/handlers"
import { UserE2eKeysService } from "../../src/features/user-e2e-keys"
import { streamId, workspaceId } from "../../src/lib/id"
import type { OutboxEvent } from "../../src/lib/outbox"
import type { ThreaQueueManager } from "../../src/lib/queue"
import { addTestMember, refusal, setupIsolatedTestDatabase, testContentJson } from "./setup"
import { STARTER, STARTER_CAPABILITIES, sessionStarterHarness, type Scratchpad } from "./session-starter-support"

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

  async function call<T = { stream: { id: string; companionMode: string; memoryMode: string } }>(
    handler: Handler,
    input: { workspace: string; userId: string; streamId?: string; body: unknown }
  ): Promise<T> {
    let payload: unknown
    const res = {} as Response
    res.status = (() => res) as Response["status"]
    res.send = (() => res) as Response["send"]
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
    return payload as T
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

  test("should refuse an agent on a stream that is not the caller's own open root scratchpad", async () => {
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
    const member = (await addTestMember(pool, who.workspace, `workos-${crypto.randomUUID()}`)).id
    await StreamMemberRepository.insert(pool, who.workspace, pad, member)

    expect({
      channel: await refusal(setAgent(who, channel, who.bot)),
      thread: await refusal(setAgent(who, thread, who.bot)),
      archived: await refusal(setAgent(who, archived, who.bot)),
      notOwner: await refusal(setAgent(who, pad, who.bot, member)),
      notOwnerClearing: await refusal(setAgent(who, pad, null, member)),
    }).toEqual({
      channel: { status: 400, code: "AGENT_STREAM_NOT_SCRATCHPAD" },
      thread: { status: 400, code: "AGENT_STREAM_NOT_SCRATCHPAD" },
      archived: { status: 409, code: "SCRATCHPAD_ARCHIVED" },
      notOwner: { status: 403, code: "FORBIDDEN" },
      notOwnerClearing: { status: 403, code: "FORBIDDEN" },
    })
  })

  describe("on an encrypted scratchpad", () => {
    const starterKey = { keyId: "rek_starter_host", publicKey: Buffer.alloc(32, 3).toString("base64") }
    const sessionKey = { keyId: "rek_session_new", publicKey: Buffer.alloc(32, 5).toString("base64") }

    type AgentAnswer = {
      stream: { id: string; companionMode: string; agentBotId: string | null; e2eActors?: unknown[] }
      keyRoll?: E2eKeyRoll | null
    }

    async function seedEncrypted() {
      const who = await seedOwner()
      const { key } = await new UserE2eKeysService(pool).setupUserKey({
        workspaceId: who.workspace,
        userId: who.owner,
        publicKey: Buffer.alloc(32, 7),
        slots: [
          {
            kind: "passphrase",
            wrappedPrivate: Buffer.from("synthetic-bundle"),
            kdfSalt: Buffer.alloc(16, 1),
            kdfParams: { algorithm: "argon2id", m: 65536, t: 3, p: 1, version: 19 },
          },
          { kind: "recovery", wrappedPrivate: Buffer.from("synthetic-recovery"), kdfSalt: Buffer.alloc(16, 2) },
        ],
      })
      const { stream } = await call(handlers.create, {
        workspace: who.workspace,
        userId: who.owner,
        body: { type: "scratchpad", displayName: "Sealed plans", e2eEnabled: true, e2eOwnerKeyId: key.keyId },
      })
      const pad = { workspace: who.workspace, root: stream.id, owner: who.owner, bot: who.bot }
      return { ...who, ownerKeyId: key.keyId, pad }
    }

    const pickAgent = (pad: Scratchpad, botId: string | null) =>
      call<AgentAnswer>(handlers.setAgent, {
        workspace: pad.workspace,
        userId: pad.owner,
        streamId: pad.root,
        body: { botId },
      })

    async function sendSealed(pad: Scratchpad, keyGeneration: number) {
      const { message } = await new EventService(pool).createMessageForPrincipalReturningConversation(
        { kind: "user", userId: pad.owner },
        {
          workspaceId: pad.workspace,
          streamId: pad.root,
          authorId: pad.owner,
          authorType: AuthorTypes.USER,
          contentJson: testContentJson(E2E_PLACEHOLDER_CONTENT_MARKDOWN),
          contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
          ciphertext: Buffer.from("sealed-turn"),
          envelope: { v: 2, keyGeneration, iv: "aXY=", aad: "YWFk" },
          e2eVersion: 2,
        }
      )
      const notices = await harness.service.reconcileInvocationSource({
        workspaceId: pad.workspace,
        sourceMessageId: message.id,
      })
      return { message, notices }
    }

    const outboxPayloads = async (eventType: string, root: string) =>
      (
        await pool.query<{ payload: unknown }>(
          "SELECT payload FROM outbox WHERE event_type = $1 AND (payload->>'streamId' = $2 OR payload->>'rootStreamId' = $2) ORDER BY id",
          [eventType, root]
        )
      ).rows.map((row) => row.payload)

    const claimAs = (pad: Scratchpad, link: { instanceId: string; runtimeSessionId: string }) =>
      harness.call(harness.handlers.claimBotInvocation, pad, {
        body: {
          runtimeKind: "t3code",
          instanceId: link.instanceId,
          runtimeSessionId: link.runtimeSessionId,
          supportedCapabilities: ["active-scratchpad"],
        },
      }) as Promise<{ data: { id: string; sealedContext?: SealedTurnContext } | null }>

    test("should make the bot an actor once and answer the invite's roll to the starter's key when the owner picks it", async () => {
      const { pad } = await seedEncrypted()
      await harness.postStarter(pad, STARTER, STARTER_CAPABILITIES, [starterKey])

      const first = await pickAgent(pad, pad.bot)
      const again = await pickAgent(pad, pad.bot)

      const actor = expect.objectContaining({ kind: "bot", actorId: pad.bot })
      expect({ first, again, grants: await outboxPayloads("bot:e2e_grant", pad.root) }).toEqual({
        first: {
          stream: expect.objectContaining({
            id: pad.root,
            agentBotId: pad.bot,
            companionMode: CompanionModes.OFF,
            e2eEnabled: true,
            e2eActors: [actor],
          }),
          keyRoll: {
            nextGeneration: 1,
            recipients: [{ recipientKeyId: starterKey.keyId, recipientKind: "bot", publicKey: starterKey.publicKey }],
          },
        },
        again: {
          stream: expect.objectContaining({ id: pad.root, agentBotId: pad.bot, e2eActors: [actor] }),
          keyRoll: null,
        },
        grants: [{ workspaceId: pad.workspace, botId: pad.bot, streamId: pad.root }],
      })
    })

    test("should grant the bot and answer a roll once when the owner picks it twice at the same time", async () => {
      const { pad } = await seedEncrypted()
      await harness.postStarter(pad, STARTER, STARTER_CAPABILITIES, [starterKey])

      const answers = await Promise.all([pickAgent(pad, pad.bot), pickAgent(pad, pad.bot)])

      expect({
        rolls: answers.map(({ keyRoll }) => keyRoll?.nextGeneration ?? null).sort(),
        grants: await outboxPayloads("bot:e2e_grant", pad.root),
      }).toEqual({
        rolls: [1, null],
        grants: [{ workspaceId: pad.workspace, botId: pad.bot, streamId: pad.root }],
      })
    })

    test("should share one grant between the invite route and the agent pick, whichever comes first", async () => {
      const { pad } = await seedEncrypted()
      const invitedFirst = await seedBot(pad.workspace, pad.owner)
      const invite = (actorId: string) =>
        call<AgentAnswer>(handlers.inviteActor, {
          workspace: pad.workspace,
          userId: pad.owner,
          streamId: pad.root,
          body: { kind: "bot", actorId },
        })

      await invite(invitedFirst)
      const pickedAfterInvite = await pickAgent(pad, invitedFirst)
      await pickAgent(pad, pad.bot)
      const inviteAfterPick = await refusal(invite(pad.bot))

      expect({
        pickedAfterInvite: pickedAfterInvite.keyRoll,
        inviteAfterPick,
        grants: (await outboxPayloads("bot:e2e_grant", pad.root)).map((grant) => (grant as { botId: string }).botId),
      }).toEqual({
        pickedAfterInvite: null,
        inviteAfterPick: { status: 409, code: "ACTOR_ALREADY_INVITED" },
        grants: [invitedFirst, pad.bot],
      })
    })

    test("should keep every picked bot's grant when the owner switches or clears the agent", async () => {
      const { pad } = await seedEncrypted()
      const next = await seedBot(pad.workspace, pad.owner)
      await pickAgent(pad, pad.bot)

      const switched = await pickAgent(pad, next)
      const cleared = await pickAgent(pad, null)

      const actorIds = (
        await pool.query<{ actor_id: string }>(
          "SELECT actor_id FROM e2e_stream_actors WHERE stream_id = $1 AND kind = 'bot' ORDER BY actor_id",
          [pad.root]
        )
      ).rows.map((row) => row.actor_id)
      const e2eFields = { e2eEnabled: true, e2eActors: expect.arrayContaining([expect.anything()]) }
      expect({ switched, cleared, actorIds }).toEqual({
        switched: { stream: expect.objectContaining({ agentBotId: next, ...e2eFields }), keyRoll: null },
        cleared: { stream: expect.objectContaining({ agentBotId: null, ...e2eFields }) },
        actorIds: [pad.bot, next].sort(),
      })
    })

    test("should hand the first sealed turn with its sealed context to the started session holding the wrapped key", async () => {
      const { pad, ownerKeyId } = await seedEncrypted()
      await harness.postStarter(pad, STARTER, STARTER_CAPABILITIES, [starterKey])
      const { keyRoll } = await pickAgent(pad, pad.bot)
      const botWrap = {
        wrapEnc: Buffer.from("bot-enc").toString("base64"),
        wrapCt: Buffer.from("bot-ct").toString("base64"),
      }
      await call(handlers.rollE2eKey, {
        workspace: pad.workspace,
        userId: pad.owner,
        streamId: pad.root,
        body: {
          keyGeneration: keyRoll!.nextGeneration,
          wraps: [
            { recipientKeyId: ownerKeyId, recipientKind: "user", wrapEnc: "b3duZXI=", wrapCt: "b3duZXI=" },
            ...keyRoll!.recipients.map(({ recipientKeyId, recipientKind }) => ({
              recipientKeyId,
              recipientKind,
              ...botWrap,
            })),
          ],
        },
      })

      const { message } = await sendSealed(pad, keyRoll!.nextGeneration)
      const link = (await harness.activeRootLink(pad))!
      const pending = await harness.invocations(pad)
      await harness.postPresence(pad, {
        instanceId: link.instanceId,
        runtimeSessionId: link.runtimeSessionId,
        e2eKeys: [starterKey],
      })
      const claimed = await claimAs(pad, link)

      expect({ pending, claimed, nudges: await outboxPayloads("e2e:rewrap_needed", pad.root) }).toEqual({
        pending: [
          expect.objectContaining({
            source_message_id: message.id,
            status: "pending",
            target_instance_id: link.instanceId,
            target_runtime_session_id: link.runtimeSessionId,
          }),
        ],
        claimed: {
          data: expect.objectContaining({
            sealedContext: expect.objectContaining({
              wraps: [{ keyGeneration: 1, ...botWrap }],
              reply: { keyGeneration: 1, senderId: pad.bot },
            }),
          }),
        },
        nudges: [],
      })
    })

    test("should hold the turn back from a session whose key is not wrapped and ask the owner to re-wrap", async () => {
      const { pad } = await seedEncrypted()
      await harness.postStarter(pad)
      const { keyRoll } = await pickAgent(pad, pad.bot)
      await sendSealed(pad, 0)
      const link = (await harness.activeRootLink(pad))!

      await harness.postPresence(pad, {
        instanceId: link.instanceId,
        runtimeSessionId: link.runtimeSessionId,
        e2eKeys: [sessionKey],
      })

      const claimed = await claimAs(pad, link)

      expect({
        keyRoll,
        claimed,
        turns: (await harness.invocations(pad)).map(({ status }) => status),
        nudges: await outboxPayloads("e2e:rewrap_needed", pad.root),
      }).toEqual({
        keyRoll: null,
        claimed: { data: null },
        turns: ["pending"],
        nudges: [{ workspaceId: pad.workspace, rootStreamId: pad.root, targetUserId: pad.owner }],
      })
    })

    const reviveWrap = (pad: Scratchpad, keyGeneration: number, recipientKeyId: string) =>
      call(handlers.reviveE2eActorKeyWraps, {
        workspace: pad.workspace,
        userId: pad.owner,
        streamId: pad.root,
        body: {
          keyGeneration,
          wraps: [{ recipientKeyId, recipientKind: "bot", wrapEnc: "Ym90LWVuYw==", wrapCt: "Ym90LWN0" }],
        },
      })

    const availabilitySignals = async (botId: string) =>
      (
        await pool.query<{ payload: { invocationId: string; targetRuntimeSessionId: string | null } }>(
          "SELECT payload FROM outbox WHERE event_type = 'bot_invocation:available' AND payload->>'botId' = $1 ORDER BY id",
          [botId]
        )
      ).rows.map(({ payload }) => ({
        invocationId: payload.invocationId,
        targetRuntimeSessionId: payload.targetRuntimeSessionId,
      }))

    test("should signal the waiting turn once when the owner wraps the session's key, and then hand it over", async () => {
      const { pad } = await seedEncrypted()
      await harness.postStarter(pad)
      await pickAgent(pad, pad.bot)
      await sendSealed(pad, 0)
      const link = (await harness.activeRootLink(pad))!
      const signalsOnSend = await availabilitySignals(pad.bot)
      await harness.postPresence(pad, {
        instanceId: link.instanceId,
        runtimeSessionId: link.runtimeSessionId,
        e2eKeys: [sessionKey],
      })
      const heldBack = await claimAs(pad, link)

      await reviveWrap(pad, 0, sessionKey.keyId)
      const signalsOnWrap = await availabilitySignals(pad.bot)
      await reviveWrap(pad, 0, sessionKey.keyId)
      const claimed = await claimAs(pad, link)

      const signal = { invocationId: signalsOnSend[0]?.invocationId, targetRuntimeSessionId: link.runtimeSessionId }
      const signals = await availabilitySignals(pad.bot)
      expect({ signalsOnSend, heldBack, signalsOnWrap, signals, claimed: claimed.data?.id }).toEqual({
        signalsOnSend: [signal],
        heldBack: { data: null },
        signalsOnWrap: [signal, signal],
        signals: [signal, signal],
        claimed: signal.invocationId,
      })
    })

    test("should signal nothing when the owner wraps the bot's key and no turn waits", async () => {
      const { pad, ownerKeyId } = await seedEncrypted()
      await harness.postStarter(pad, STARTER, STARTER_CAPABILITIES, [starterKey])
      await pickAgent(pad, pad.bot)

      await reviveWrap(pad, 0, starterKey.keyId)
      await call(handlers.rollE2eKey, {
        workspace: pad.workspace,
        userId: pad.owner,
        streamId: pad.root,
        body: {
          keyGeneration: 1,
          wraps: [
            { recipientKeyId: ownerKeyId, recipientKind: "user", wrapEnc: "b3duZXI=", wrapCt: "b3duZXI=" },
            { recipientKeyId: starterKey.keyId, recipientKind: "bot", wrapEnc: "Ym90LWVuYw==", wrapCt: "Ym90LWN0" },
          ],
        },
      })

      expect(await availabilitySignals(pad.bot)).toEqual([])
    })

    test("should send the owner notice events and post no plaintext when the agent is unlinked or its start fails", async () => {
      const { pad } = await seedEncrypted()
      await pickAgent(pad, pad.bot)
      const unlinked = await sendSealed(pad, 0)
      for (const notice of unlinked.notices) {
        await postBotRuntimeNotice(
          { db: pool, eventService: new EventService(pool) },
          {
            workspaceId: pad.workspace,
            botId: notice.botId,
            streamId: notice.streamId,
            recipientUserId: notice.recipientUserId,
            contentMarkdown: notice.contentMarkdown,
            clientMessageId: `bot-runtime-unlinked:${notice.rootStreamId}:${unlinked.message.id}`,
            notice: "missing_session_link",
            detail: null,
          }
        )
      }
      await harness.postStarter(pad)
      await sendSealed(pad, 0)
      const link = (await harness.activeRootLink(pad))!

      const failed = await harness.call(harness.handlers.failBotRuntimeSessionStart, pad, {
        body: { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId, message: "T3 Code is missing" },
      })
      const plain = await seedAgentScratchpadWithQueuedTurn()
      await harness.call(harness.handlers.failBotRuntimeSessionStart, plain.pad, {
        body: {
          instanceId: plain.link.instanceId,
          runtimeSessionId: plain.link.runtimeSessionId,
          message: "T3 Code is missing",
        },
      })
      const { rows } = await pool.query<{ author_type: string; has_ciphertext: boolean }>(
        "SELECT author_type, ciphertext IS NOT NULL AS has_ciphertext FROM messages WHERE stream_id = $1 ORDER BY sequence",
        [pad.root]
      )
      const noticeEvents = await pool.query<{ payload: unknown }>(
        `SELECT DISTINCT payload, payload->>'notice' AS notice FROM outbox
         WHERE event_type = 'bot_runtime:notice' AND payload->>'streamId' = ANY($1) ORDER BY notice`,
        [[pad.root, plain.pad.root]]
      )
      const owner = { workspaceId: pad.workspace, targetUserId: pad.owner, streamId: pad.root, botId: pad.bot }

      expect({
        unlinkedNotices: unlinked.notices.length,
        failed,
        link: await harness.activeRootLink(pad),
        messages: rows,
        noticeEvents: noticeEvents.rows.map((row) => row.payload),
      }).toEqual({
        unlinkedNotices: 1,
        failed: { data: { linkId: link.id, rootStreamId: pad.root, activeStreamId: pad.root, status: "ended" } },
        link: null,
        messages: [
          { author_type: "user", has_ciphertext: true },
          { author_type: "user", has_ciphertext: true },
        ],
        noticeEvents: [
          { ...owner, notice: "missing_session_link", detail: null },
          { ...owner, notice: "session_start_failed", detail: "T3 Code is missing" },
        ],
      })
    })

    test("should still refuse a bot agent when an encrypted scratchpad is created", async () => {
      const { pad, ownerKeyId } = await seedEncrypted()

      expect(
        await refusal(
          call(handlers.create, {
            workspace: pad.workspace,
            userId: pad.owner,
            body: {
              type: "scratchpad",
              displayName: "Sealed with agent",
              e2eEnabled: true,
              e2eOwnerKeyId: ownerKeyId,
              agentBotId: pad.bot,
            },
          })
        )
      ).toEqual({ status: 400, code: "SCRATCHPAD_AGENT_E2E_UNSUPPORTED" })
    })
  })
})
