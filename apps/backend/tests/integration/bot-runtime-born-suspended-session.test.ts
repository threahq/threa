import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { AuthorTypes, type BotTrait } from "@threahq/types"
import { BotChannelAccessRepository } from "../../src/features/api-keys"
import {
  BotRuntimeSessionLinkRepository,
  StreamActiveActorRepository,
  listSessionStarters,
  resolveRuntimeKindConfig,
} from "../../src/features/bot-runtimes"
import {
  CommandAvailabilityService,
  CommandDispatchService,
  CommandRegistry,
  createCommandHandlers,
} from "../../src/features/commands"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { EventService, MessageRepository } from "../../src/features/messaging"
import { BotRepository } from "../../src/features/public-api"
import { StreamMemberRepository } from "../../src/features/streams"
import { botChannelAccessId, streamId, workspaceId } from "../../src/lib/id"
import { addTestMember, refusal, setupIsolatedTestDatabase } from "./setup"
import { STARTER, STARTER_CAPABILITIES, sessionStarterHarness, type Scratchpad } from "./session-starter-support"

describe("a first message starts a born-suspended session", () => {
  let pool: Pool
  let cleanup: () => Promise<void>
  let harness: ReturnType<typeof sessionStarterHarness>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("born_suspended_session")
    pool = isolated.pool
    cleanup = isolated.cleanup
    harness = sessionStarterHarness(pool)
  }, 30_000)

  afterAll(async () => {
    await cleanup?.()
  }, 30_000)

  const service = () => harness.service
  const handlers = () => harness.handlers
  const call: ReturnType<typeof sessionStarterHarness>["call"] = (...args) => harness.call(...args)
  const postPresence: ReturnType<typeof sessionStarterHarness>["postPresence"] = (...args) =>
    harness.postPresence(...args)
  const postStarter: ReturnType<typeof sessionStarterHarness>["postStarter"] = (...args) => harness.postStarter(...args)
  const sendMessage: ReturnType<typeof sessionStarterHarness>["sendMessage"] = (...args) => harness.sendMessage(...args)
  const activeRootLink: ReturnType<typeof sessionStarterHarness>["activeRootLink"] = (...args) =>
    harness.activeRootLink(...args)
  const invocations: ReturnType<typeof sessionStarterHarness>["invocations"] = (...args) => harness.invocations(...args)

  async function seedRoot(workspace: string, owner: string, name: string): Promise<string> {
    const root = streamId()
    await pool.query(
      "INSERT INTO streams (id, workspace_id, type, visibility, created_by, display_name) VALUES ($1, $2, 'scratchpad', 'private', $3, $4)",
      [root, workspace, owner, name]
    )
    await StreamMemberRepository.insert(pool, workspace, root, owner)
    return root
  }

  async function grant(pad: Scratchpad, root: string) {
    await BotChannelAccessRepository.grantAccess(pool, {
      id: botChannelAccessId(),
      workspaceId: pad.workspace,
      botId: pad.bot,
      streamId: root,
      grantedBy: pad.owner,
    })
  }

  async function seedBot(workspace: string, owner: string, traits: BotTrait[]): Promise<string> {
    const bot = `bot_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`
    await BotRepository.create(pool, {
      id: bot,
      workspaceId: workspace,
      type: "personal",
      ownerUserId: owner,
      traits,
      slug: `desk-${crypto.randomUUID().slice(0, 8)}`,
      name: "Desk agent",
    })
    return bot
  }

  async function seedScratchpad(traits: BotTrait[] = ["active-scratchpad"]): Promise<Scratchpad> {
    const workspace = workspaceId()
    const owner = (await addTestMember(pool, workspace, `workos-${crypto.randomUUID()}`)).id
    const root = await seedRoot(workspace, owner, "Plan the week")
    const bot = await seedBot(workspace, owner, traits)
    const pad = { workspace, root, owner, bot }
    await grant(pad, root)
    await service().setActiveActor({
      workspaceId: workspace,
      rootStreamId: root,
      actorType: "bot",
      actorId: bot,
      createdBy: owner,
    })
    return pad
  }

  async function waitForLinkInsertWaiters(count: number) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { rows } = await pool.query<{ waiting: number }>(
        `SELECT COUNT(*)::int AS waiting FROM pg_locks
         WHERE database = (SELECT oid FROM pg_database WHERE datname = current_database())
           AND (relation = 'bot_runtime_session_links'::regclass OR locktype = 'advisory') AND NOT granted`
      )
      if (rows[0]!.waiting >= count) return
      await Bun.sleep(25)
    }
    throw new Error(`fewer than ${count} link inserts queued behind the gate or each other`)
  }

  const startable = async (pad: Scratchpad, starterInstanceId = STARTER) =>
    call(handlers().listStartableBotRuntimeSessions, pad, { query: { starterInstanceId } })

  const failStart = (pad: Scratchpad, link: { instanceId: string; runtimeSessionId: string }, message: string) =>
    call(handlers().failBotRuntimeSessionStart, pad, {
      body: { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId, message },
    })

  const startFailedNotice = (pad: Scratchpad, runtimeSessionId: string) =>
    MessageRepository.findByClientMessageId(
      pool,
      pad.workspace,
      pad.root,
      `bot-runtime-start-failed:${pad.root}:${runtimeSessionId}`
    )

  async function noticeEvents(pad: Scratchpad) {
    const { rows } = await pool.query<{ payload: unknown }>(
      `SELECT payload FROM outbox WHERE event_type = 'bot_runtime:notice' AND payload->>'streamId' = $1 ORDER BY id`,
      [pad.root]
    )
    return rows.map((row) => row.payload)
  }

  const expireStarter = (pad: Scratchpad, instanceId: string) =>
    pool.query(
      "UPDATE bot_runtime_instances SET last_seen_at = NOW() - INTERVAL '10 minutes' WHERE bot_id = $1 AND instance_id = $2",
      [pad.bot, instanceId]
    )

  const linkConnector = (pad: Scratchpad, botId = pad.bot) =>
    service().createOrLinkPiRemoteSession({
      workspaceId: pad.workspace,
      botId,
      runtimeKind: "t3code",
      instanceId: "connector-instance",
      runtimeSessionId: "connector-session",
      rootStreamId: pad.root,
      activeStreamId: pad.root,
      linkedBy: pad.owner,
    })

  const runtimeCommandsFor = async (pad: Scratchpad) =>
    (
      await new CommandAvailabilityService({ pool, commandRegistry: new CommandRegistry() }).listStreamCommands({
        workspaceId: pad.workspace,
        userId: pad.owner,
        streamId: pad.root,
      })
    )
      .filter((command) => command.kind === "bot-runtime")
      .map((command) => command.name)

  const sessionCommands = { supportsSessionControlCommands: true, sessionControlCommands: ["status"] }

  const claim = (pad: Scratchpad, instanceId: string, runtimeSessionId: string) =>
    service().claimNextInvocation({
      workspaceId: pad.workspace,
      botId: pad.bot,
      instanceId,
      runtimeSessionId,
      runtimeKind: "t3code",
      claimToken: `claim-${crypto.randomUUID()}`,
      supportedCapabilities: ["active-scratchpad"],
      claimTtlSeconds: 60,
    })

  test("should link one session for the starter and queue every turn on it when a fresh starter is present", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)

    const first = await sendMessage(pad, "draft the release notes")
    const second = await sendMessage(pad, "and the changelog")

    const link = await activeRootLink(pad)
    expect(link).toMatchObject({
      runtimeKind: "t3code",
      instanceId: expect.stringMatching(/^brsi_/),
      runtimeSessionId: expect.stringMatching(/^brss_/),
      linkedBy: pad.owner,
      metadata: { starterInstanceId: STARTER },
    })
    const targeted = {
      status: "pending",
      cancellation_reason: null,
      target_instance_id: link!.instanceId,
      target_runtime_session_id: link!.runtimeSessionId,
    }
    expect({
      notices: [...first.notices, ...second.notices],
      invocations: await invocations(pad),
      startable: await startable(pad),
      otherStarter: await startable(pad, "starter-laptop"),
    }).toEqual({
      notices: [],
      invocations: [
        { source_message_id: first.message.id, ...targeted },
        { source_message_id: second.message.id, ...targeted },
      ],
      startable: {
        data: [
          {
            rootStreamId: pad.root,
            instanceId: link!.instanceId,
            runtimeSessionId: link!.runtimeSessionId,
            runtimeKind: "t3code",
            displayName: "Plan the week",
            model: null,
          },
        ],
      },
      otherStarter: { data: [] },
    })
  })

  test("should start the scratchpad's own agent when the first message mentions it beside another bot", async () => {
    const pad = await seedScratchpad(["active-scratchpad", "mentionable"])
    const other = await seedBot(pad.workspace, pad.owner, ["mentionable"])
    await grant({ ...pad, bot: other }, pad.root)
    await postStarter(pad)
    await postStarter({ ...pad, bot: other }, "starter-other")
    const mention = (id: string) => ({ type: "mention", attrs: { id, slug: id, mentionType: "bot" } })

    await sendMessage(pad, "@other @desk hello", {
      type: "doc",
      content: [{ type: "paragraph", content: [mention(other), mention(pad.bot), { type: "text", text: " hello" }] }],
    })

    const link = await activeRootLink(pad)
    const { rows } = await pool.query(
      "SELECT actor_id, trigger, target_runtime_session_id FROM bot_invocations WHERE workspace_id = $1",
      [pad.workspace]
    )
    expect({
      starter: link?.metadata,
      otherLink: await activeRootLink({ ...pad, bot: other }),
      invocations: new Map(rows.map((row) => [row.actor_id, [row.trigger, row.target_runtime_session_id]])),
    }).toEqual({
      starter: { starterInstanceId: STARTER },
      otherLink: null,
      invocations: new Map([
        [other, ["mention", null]],
        [pad.bot, ["mention", link!.runtimeSessionId]],
      ]),
    })
  })

  const pickModel = (pad: Scratchpad, model: string | null) =>
    service().setScratchpadAgent({
      workspaceId: pad.workspace,
      rootStreamId: pad.root,
      userId: pad.owner,
      botId: pad.bot,
      model,
    })

  async function agentEvents(pad: Scratchpad) {
    const { rows } = await pool.query<{ bot: string | null; model: string | null }>(
      `SELECT payload->'stream'->>'agentBotId' AS bot, payload->'stream'->>'agentModel' AS model FROM outbox
       WHERE event_type = 'stream:updated' AND payload->>'streamId' = $1 AND payload->'stream' ? 'agentModel'
       ORDER BY id`,
      [pad.root]
    )
    return rows
  }

  test("should hand each linked session the model picked when it was linked", async () => {
    const pad = await seedScratchpad()
    await pickModel(pad, "opus")
    await postStarter(pad)

    await sendMessage(pad, "draft the release notes")
    const first = await activeRootLink(pad)
    const firstListing = await startable(pad)
    await pickModel(pad, "sonnet")
    const afterRepick = await startable(pad)
    await failStart(pad, first!, "no such model")
    await sendMessage(pad, "try again")
    const second = await activeRootLink(pad)

    const entry = (link: typeof first, model: string) => ({
      rootStreamId: pad.root,
      instanceId: link!.instanceId,
      runtimeSessionId: link!.runtimeSessionId,
      runtimeKind: "t3code",
      displayName: "Plan the week",
      model,
    })
    expect({
      firstListing,
      afterRepick,
      secondListing: await startable(pad),
      sameSession: first!.runtimeSessionId === second!.runtimeSessionId,
    }).toEqual({
      firstListing: { data: [entry(first, "opus")] },
      afterRepick: { data: [entry(first, "opus")] },
      secondListing: { data: [entry(second, "sonnet")] },
      sameSession: false,
    })
  })

  test("should keep the pick silently when the started session resumes its link and clear it when a connector sets another bot", async () => {
    const pad = await seedScratchpad()
    await pickModel(pad, "opus")
    await postStarter(pad)
    await sendMessage(pad, "open the project")
    const link = (await activeRootLink(pad))!
    const eventsBeforeResume = await agentEvents(pad)

    await call(handlers().createBotRuntimeSession, pad, {
      body: {
        runtimeKind: link.runtimeKind,
        instanceId: link.instanceId,
        runtimeSessionId: link.runtimeSessionId,
        displayName: "Started from the desk",
        ifArchived: "replace",
        ifMissing: "create",
      },
    })
    const afterResume = await StreamActiveActorRepository.findByRootStream(pool, pad.workspace, pad.root)
    const eventsAfterResume = await agentEvents(pad)
    const other = `bot_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`
    await BotRepository.create(pool, {
      id: other,
      workspaceId: pad.workspace,
      type: "personal",
      ownerUserId: pad.owner,
      traits: ["active-scratchpad"],
      slug: `desk-${crypto.randomUUID().slice(0, 8)}`,
      name: "Other desk agent",
    })
    await service().setActiveActor({
      workspaceId: pad.workspace,
      rootStreamId: pad.root,
      actorType: "bot",
      actorId: other,
      createdBy: pad.owner,
    })
    const afterOtherBot = await StreamActiveActorRepository.findByRootStream(pool, pad.workspace, pad.root)

    expect({
      afterResume: afterResume?.model,
      newEventsOnResume: eventsAfterResume.length - eventsBeforeResume.length,
      afterOtherBot: [afterOtherBot?.actorId, afterOtherBot?.model],
      lastEvent: (await agentEvents(pad)).at(-1),
    }).toEqual({
      afterResume: "opus",
      newEventsOnResume: 0,
      afterOtherBot: [other, null],
      lastEvent: { bot: other, model: null },
    })
  })

  test("should link one session when two first messages reconcile concurrently", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    const gate = await pool.connect()
    await gate.query("BEGIN")
    await gate.query("LOCK TABLE bot_runtime_session_links IN SHARE MODE")
    const racing = Promise.all([sendMessage(pad, "first racer"), sendMessage(pad, "second racer")])
    try {
      await waitForLinkInsertWaiters(2)
    } finally {
      await gate.query("COMMIT")
      gate.release()
    }
    await racing

    const { rows } = await pool.query<{ runtime_session_id: string }>(
      "SELECT runtime_session_id FROM bot_runtime_session_links WHERE workspace_id = $1",
      [pad.workspace]
    )
    expect(rows).toHaveLength(1)
    expect(new Set((await invocations(pad)).map((row) => row.target_runtime_session_id))).toEqual(
      new Set([rows[0]!.runtime_session_id])
    )
  })

  test("should pick the most recently seen starter when the bot has several", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad, "starter-old")
    await postPresence(pad, { instanceId: "starter-new", runtimeKind: "pi-local", capabilities: STARTER_CAPABILITIES })

    await sendMessage(pad, "which machine?")

    expect(await activeRootLink(pad)).toMatchObject({
      runtimeKind: "pi-local",
      metadata: { starterInstanceId: "starter-new" },
    })
  })

  test("should keep untargeted routing and link nothing when the starter's runtime kind does not link sessions", async () => {
    const pad = await seedScratchpad()
    await postPresence(pad, { instanceId: STARTER, runtimeKind: "custom", capabilities: STARTER_CAPABILITIES })

    const { message, notices } = await sendMessage(pad, "no session needed")

    expect({ notices, link: await activeRootLink(pad), invocations: await invocations(pad) }).toEqual({
      notices: [],
      link: null,
      invocations: [
        {
          source_message_id: message.id,
          status: "pending",
          cancellation_reason: null,
          target_instance_id: null,
          target_runtime_session_id: null,
        },
      ],
    })
  })

  test("should give the turn to the runtime that claims with the link's ids and to no other instance", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    const { message } = await sendMessage(pad, "summarize the thread")
    const link = (await activeRootLink(pad))!
    await postPresence(pad, { instanceId: "other-instance", runtimeSessionId: "other-session" })
    await postPresence(pad, { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId })

    expect({
      other: await claim(pad, "other-instance", "other-session"),
      starter: await claim(pad, STARTER, "starter-session"),
    }).toEqual({ other: null, starter: null })
    expect(await claim(pad, link.instanceId, link.runtimeSessionId)).toMatchObject({
      sourceMessageId: message.id,
      status: "claimed",
      claimedByInstanceId: link.instanceId,
      claimedRuntimeSessionId: link.runtimeSessionId,
    })
  })

  test("should resume the link from the connector's session call and leave startable once the runtime posts presence", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "open the project")
    const link = (await activeRootLink(pad))!

    const resumed = await call(handlers().createBotRuntimeSession, pad, {
      body: {
        runtimeKind: link.runtimeKind,
        instanceId: link.instanceId,
        runtimeSessionId: link.runtimeSessionId,
        displayName: "Started from the desk",
        ifArchived: "replace",
        ifMissing: "create",
      },
    })
    await postPresence(pad, { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId })

    expect({ resumed, startable: await startable(pad) }).toEqual({
      resumed: {
        data: {
          linkId: link.id,
          rootStreamId: pad.root,
          activeStreamId: pad.root,
          runtimeSessionId: link.runtimeSessionId,
          streamUrlPath: `/w/${pad.workspace}/s/${pad.root}`,
          e2eEnabled: false,
        },
      },
      startable: { data: [] },
    })
  })

  test("should post the not-linked notice and link nothing without a fresh starter", async () => {
    const noStarter = await seedScratchpad()
    await postPresence(noStarter, { instanceId: "plain-runtime", runtimeSessionId: "elsewhere" })
    const expired = await seedScratchpad()
    await postStarter(expired)
    await pool.query(
      "UPDATE bot_runtime_instances SET last_seen_at = NOW() - INTERVAL '10 minutes' WHERE bot_id = $1",
      [expired.bot]
    )
    const notice = (
      resolveRuntimeKindConfig("t3code") as { missingSessionLinkNotice: (name: string) => string }
    ).missingSessionLinkNotice("Desk agent")

    for (const pad of [noStarter, expired]) {
      const { notices } = await sendMessage(pad, "anyone there?")
      expect({ notices, link: await activeRootLink(pad), invocations: await invocations(pad) }).toEqual({
        notices: [
          {
            botId: pad.bot,
            streamId: pad.root,
            rootStreamId: pad.root,
            recipientUserId: pad.owner,
            contentMarkdown: notice,
          },
        ],
        link: null,
        invocations: [],
      })
    }
  })

  test("should post the not-linked notice and link nothing when a connector once linked the bot to the scratchpad", async () => {
    const pad = await seedScratchpad()
    const connector = await linkConnector(pad)
    await BotRuntimeSessionLinkRepository.endActiveByRuntimeSession(pool, {
      workspaceId: pad.workspace,
      botId: pad.bot,
      instanceId: connector.instanceId,
      runtimeSessionId: connector.runtimeSessionId,
    })
    await postStarter(pad)

    const { notices } = await sendMessage(pad, "are you back?")

    expect({ notices: notices.map((notice) => notice.botId), link: await activeRootLink(pad) }).toEqual({
      notices: [pad.bot],
      link: null,
    })
  })

  test("should link a new session after the starter's link ended even when a runtime attached a session to one of its threads", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    const first = await sendMessage(pad, "split this up")
    const ended = (await activeRootLink(pad))!
    await service().attachRuntimeSessionToThread({
      workspaceId: pad.workspace,
      botId: pad.bot,
      ownerUserId: pad.owner,
      runtimeKind: "t3code",
      instanceId: "thread-instance",
      runtimeSessionId: "thread-session",
      rootStreamId: pad.root,
      anchorId: first.message.id,
      displayName: "Side task",
      traits: ["active-scratchpad"],
    })
    await failStart(pad, ended, "The machine went away.")

    const { notices } = await sendMessage(pad, "try again")

    const relinked = await activeRootLink(pad)
    expect({
      notices,
      metadata: relinked?.metadata,
      newSession: relinked !== null && relinked.runtimeSessionId !== ended.runtimeSessionId,
    }).toEqual({ notices: [], metadata: { starterInstanceId: STARTER }, newSession: true })
  })

  test("should move an unstarted session and its queued turns to the fresh starter when its own starter went stale", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad, "starter-a")
    const first = await sendMessage(pad, "start on the desk")
    const link = (await activeRootLink(pad))!
    await expireStarter(pad, "starter-a")
    await postStarter(pad, "starter-b")

    const second = await sendMessage(pad, "the desk is asleep")

    const entry = {
      rootStreamId: pad.root,
      instanceId: link.instanceId,
      runtimeSessionId: link.runtimeSessionId,
      runtimeKind: "t3code",
      displayName: "Plan the week",
      model: null,
    }
    const targeted = {
      status: "pending",
      cancellation_reason: null,
      target_instance_id: link.instanceId,
      target_runtime_session_id: link.runtimeSessionId,
    }
    expect({
      staleStarter: await startable(pad, "starter-a"),
      freshStarter: await startable(pad, "starter-b"),
      invocations: await invocations(pad),
    }).toEqual({
      staleStarter: { data: [] },
      freshStarter: { data: [entry] },
      invocations: [
        { source_message_id: first.message.id, ...targeted },
        { source_message_id: second.message.id, ...targeted },
      ],
    })
  })

  test("should end the replaced bot's unstarted session when another bot's runtime links itself to the scratchpad", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "start working")
    const other = `bot_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`
    await BotRepository.create(pool, {
      id: other,
      workspaceId: pad.workspace,
      type: "personal",
      ownerUserId: pad.owner,
      traits: ["active-scratchpad"],
      slug: `desk-${crypto.randomUUID().slice(0, 8)}`,
      name: "Other desk agent",
    })

    await linkConnector(pad, other)

    expect({
      link: await activeRootLink(pad),
      startable: await startable(pad),
      turns: (await invocations(pad)).map((row) => row.status),
    }).toEqual({ link: null, startable: { data: [] }, turns: ["cancelled"] })
  })

  test("should keep offering a stopped started session's commands only while its starter is fresh", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "start working")
    const link = (await activeRootLink(pad))!
    const session = {
      instanceId: link.instanceId,
      runtimeSessionId: link.runtimeSessionId,
      capabilities: sessionCommands,
    }
    await postPresence(pad, session)
    const live = await runtimeCommandsFor(pad)
    await postPresence(pad, { ...session, status: "offline" })
    const stoppedWithStarter = await runtimeCommandsFor(pad)
    await expireStarter(pad, STARTER)
    const stoppedWithStaleStarter = await runtimeCommandsFor(pad)

    expect({ live, stoppedWithStarter, stoppedWithStaleStarter }).toEqual({
      live: ["status"],
      stoppedWithStarter: ["status"],
      stoppedWithStaleStarter: [],
    })
  })

  test("should stop offering an offline connector session's commands even with a fresh starter", async () => {
    const pad = await seedScratchpad()
    const connector = await linkConnector(pad)
    await postStarter(pad)
    const session = {
      instanceId: connector.instanceId,
      runtimeSessionId: connector.runtimeSessionId,
      capabilities: sessionCommands,
    }
    await postPresence(pad, session)
    const live = await runtimeCommandsFor(pad)
    await postPresence(pad, { ...session, status: "offline" })

    expect({ live, offline: await runtimeCommandsFor(pad) }).toEqual({ live: ["status"], offline: [] })
  })

  test("should give a starter no session of its own, before or after it gets a link", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad, STARTER, { ...STARTER_CAPABILITIES, sessionControlCommands: ["model"] })
    const starterSessions = async () =>
      (
        await service().getBootstrapForRuntime({
          workspaceId: pad.workspace,
          botId: pad.bot,
          instanceId: STARTER,
          supportedCapabilities: ["active-scratchpad"],
        })
      ).activeSessionLinks

    const before = {
      streamSessions: [
        ...(
          await BotRuntimeSessionLinkRepository.findActiveByBotsAndStream(pool, {
            workspaceId: pad.workspace,
            botIds: [pad.bot],
            activeStreamId: pad.root,
          })
        ).values(),
      ],
      starterSessions: await starterSessions(),
    }
    await sendMessage(pad, "start working")
    const after = { starterSessions: await starterSessions() }

    expect({ before, after }).toEqual({
      before: { streamSessions: [], starterSessions: [] },
      after: { starterSessions: [] },
    })
  })

  test("should leave a linked scratchpad's presence alone and reach unlinked ones when the starter heartbeats", async () => {
    const pad = await seedScratchpad()
    const unlinked = await seedRoot(pad.workspace, pad.owner, "No session yet")
    await grant(pad, unlinked)
    await postStarter(pad)
    await sendMessage(pad, "start working")
    const link = (await activeRootLink(pad))!
    await postPresence(pad, { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId })

    harness.emitted.length = 0
    await postStarter(pad)

    expect(
      harness.emitted
        .filter((entry) => entry.event === "bot_runtime:presence")
        .map((entry) => ({
          room: entry.room,
          instanceId: (entry.payload as { presence: { instanceId: string } | null }).presence?.instanceId ?? null,
        }))
    ).toEqual([{ room: `ws:${pad.workspace}:stream:${unlinked}`, instanceId: STARTER }])
  })

  test("should link a session for a starter that also advertises model suggestions", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad, STARTER, { ...STARTER_CAPABILITIES, modelSuggestions: [{ value: "sonnet" }] })

    await sendMessage(pad, "start working")

    expect(await activeRootLink(pad)).toMatchObject({ status: "active", metadata: { starterInstanceId: STARTER } })
  })

  test("should send the starter to its owner's sockets on every heartbeat and none once it goes offline", async () => {
    const pad = await seedScratchpad()
    const modelSuggestions = [{ value: "sonnet", label: "Sonnet" }]

    harness.emitted.length = 0
    await postStarter(pad, STARTER, {
      ...STARTER_CAPABILITIES,
      modelSuggestions,
      sessionControlCommands: ["model"],
      startModel: "sonnet",
    })
    await postPresence(pad, { instanceId: STARTER, status: "offline", capabilities: STARTER_CAPABILITIES })

    expect(harness.emitted.filter((entry) => entry.event === "bot_runtime:session_starter")).toEqual([
      {
        room: `ws:${pad.workspace}:user:${pad.owner}`,
        event: "bot_runtime:session_starter",
        payload: {
          workspaceId: pad.workspace,
          botId: pad.bot,
          starter: {
            botId: pad.bot,
            runtimeKind: "t3code",
            lastSeenAt: expect.any(String),
            modelSuggestions,
            commands: [
              expect.objectContaining({
                name: "model",
                args: [expect.objectContaining({ name: "model", suggestions: modelSuggestions })],
              }),
            ],
            startModel: "sonnet",
            startThinkingLevel: null,
          },
        },
      },
      {
        room: `ws:${pad.workspace}:user:${pad.owner}`,
        event: "bot_runtime:session_starter",
        payload: { workspaceId: pad.workspace, botId: pad.bot, starter: null },
      },
    ])
  })

  test("should read a linked scratchpad's presence from its session when the starter heartbeats after it", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "start working")
    const link = (await activeRootLink(pad))!
    await postPresence(pad, { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId })
    await postStarter(pad)

    const presences = await service().findStreamBotPresences({
      workspaceId: pad.workspace,
      botIds: [pad.bot],
      streamId: pad.root,
      sessionLinked: true,
    })

    expect(presences.get(pad.bot)?.instanceId).toBe(link.instanceId)
  })

  test("should end the unstarted link, cancel its turn and post the notice when the start fails", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    const { message } = await sendMessage(pad, "build the thing")
    const link = (await activeRootLink(pad))!

    const failed = await failStart(pad, link, "T3 Code is not installed on this machine.")
    const notice = await startFailedNotice(pad, link.runtimeSessionId)

    expect({
      failed,
      link: await activeRootLink(pad),
      invocations: await invocations(pad),
      startable: await startable(pad),
      notice: notice && {
        authorType: notice.authorType,
        contentMarkdown: notice.contentMarkdown,
        metadata: notice.metadata,
      },
    }).toEqual({
      failed: { data: { linkId: link.id, rootStreamId: pad.root, activeStreamId: pad.root, status: "ended" } },
      link: null,
      invocations: [
        {
          source_message_id: message.id,
          status: "cancelled",
          cancellation_reason: "routing_changed",
          target_instance_id: link.instanceId,
          target_runtime_session_id: link.runtimeSessionId,
        },
      ],
      startable: { data: [] },
      notice: {
        authorType: AuthorTypes.SYSTEM,
        contentMarkdown:
          "**Desk agent could not start a session for this scratchpad.**\n\nT3 Code is not installed on this machine.",
        metadata: { "bot_runtime.notice": "session_start_failed" },
      },
    })

    const retry = await sendMessage(pad, "try again")
    const fresh = (await activeRootLink(pad))!
    expect(fresh.runtimeSessionId).not.toBe(link.runtimeSessionId)
    expect((await invocations(pad)).at(-1)).toEqual({
      source_message_id: retry.message.id,
      status: "pending",
      cancellation_reason: null,
      target_instance_id: fresh.instanceId,
      target_runtime_session_id: fresh.runtimeSessionId,
    })
  })

  test("should end the link and send the owner a notice event instead of a message in an encrypted scratchpad", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "build the thing")
    const link = (await activeRootLink(pad))!
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: pad.root,
      workspaceId: pad.workspace,
      ownerUserId: pad.owner,
      ownerUserKeyId: "e2ek_synthetic",
    })

    await failStart(pad, link, "T3 Code is not installed on this machine.")

    expect({
      link: await activeRootLink(pad),
      message: await startFailedNotice(pad, link.runtimeSessionId),
      events: await noticeEvents(pad),
    }).toEqual({
      link: null,
      message: null,
      events: [
        {
          workspaceId: pad.workspace,
          targetUserId: pad.owner,
          streamId: pad.root,
          botId: pad.bot,
          notice: "session_start_failed",
          detail: "T3 Code is not installed on this machine.",
        },
      ],
    })
  })

  test("should end the link without a notice when the start fails in a scratchpad the notice cannot reach", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "build the thing")
    const link = (await activeRootLink(pad))!
    await BotChannelAccessRepository.revokeAccess(pool, pad.workspace, pad.bot, pad.root)

    expect({
      failed: await failStart(pad, link, "T3 Code is not installed on this machine."),
      link: await activeRootLink(pad),
      startable: await startable(pad),
      notice: await startFailedNotice(pad, link.runtimeSessionId),
      events: await noticeEvents(pad),
      turns: (await invocations(pad)).map((row) => row.status),
    }).toEqual({
      failed: { data: { linkId: link.id, rootStreamId: pad.root, activeStreamId: pad.root, status: "ended" } },
      link: null,
      startable: { data: [] },
      notice: null,
      events: [],
      turns: ["cancelled"],
    })
  })

  test("should refuse a start failure for a session no starter was asked to start", async () => {
    const pad = await seedScratchpad()
    const connector = await service().createOrLinkPiRemoteSession({
      workspaceId: pad.workspace,
      botId: pad.bot,
      runtimeKind: "t3code",
      instanceId: "connector-instance",
      runtimeSessionId: "connector-session",
      rootStreamId: pad.root,
      activeStreamId: pad.root,
      linkedBy: pad.owner,
    })

    expect(await refusal(failStart(pad, connector, "not mine to fail"))).toEqual({ status: 404, code: "NOT_FOUND" })
    expect(await activeRootLink(pad)).toMatchObject({ id: connector.id, status: "active" })
  })

  test("should refuse a start failure for a session whose runtime has posted presence", async () => {
    const pad = await seedScratchpad()
    await postStarter(pad)
    await sendMessage(pad, "already running")
    const link = (await activeRootLink(pad))!
    await postPresence(pad, { instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId })

    await expect(failStart(pad, link, "late failure")).rejects.toMatchObject({
      status: 409,
      code: "RUNTIME_SESSION_STARTED",
    })
    expect(await activeRootLink(pad)).toMatchObject({ id: link.id, status: "active" })
  })

  describe("session commands before the session exists", () => {
    const modelSuggestions = [{ value: "sonnet", label: "Sonnet" }]
    const contract = {
      ...STARTER_CAPABILITIES,
      sessionControlCommands: ["model", "thinking"],
      thinkingLevels: ["low", "high"],
      modelSuggestions,
    }

    const availability = () => new CommandAvailabilityService({ pool, commandRegistry: new CommandRegistry() })

    const runtimeCommandInfos = async (pad: Scratchpad, userId = pad.owner) =>
      (await availability().listStreamCommands({ workspaceId: pad.workspace, userId, streamId: pad.root })).filter(
        (command) => command.kind === "bot-runtime"
      )

    async function dispatch(pad: Scratchpad, command: string, userId = pad.owner) {
      const commandAvailabilityService = availability()
      const handlers = createCommandHandlers({
        commandAvailabilityService,
        commandDispatchService: new CommandDispatchService({
          pool,
          commandAvailabilityService,
          botRuntimeService: service(),
          eventService: new EventService(pool),
        }),
      })
      let status = 200
      let body: unknown
      const res = {} as Response
      res.status = ((code: number) => {
        status = code
        return res
      }) as Response["status"]
      res.json = ((payload: unknown) => {
        body = payload
        return res
      }) as Response["json"]
      await handlers.dispatch(
        {
          user: { id: userId },
          workspaceId: pad.workspace,
          body: { command, streamId: pad.root },
        } as unknown as Request,
        res
      )
      return { status, commandId: (body as { commandId?: string }).commandId }
    }

    async function commandInvocations(pad: Scratchpad) {
      const { rows } = await pool.query<{
        status: string
        trigger: string
        command: string | null
        target_instance_id: string | null
        target_runtime_session_id: string | null
      }>(
        `SELECT status, trigger, metadata->'command'->>'name' AS command, target_instance_id, target_runtime_session_id
         FROM bot_invocations WHERE workspace_id = $1 ORDER BY created_at, id`,
        [pad.workspace]
      )
      return rows
    }

    async function availableHints(pad: Scratchpad) {
      const { rows } = await pool.query<{ payload: { targetRuntimeSessionId: string; sessionControlCommand: string } }>(
        `SELECT payload FROM outbox WHERE event_type = 'bot_invocation:available' AND payload->>'botId' = $1 ORDER BY id`,
        [pad.bot]
      )
      return rows.map(({ payload }) => [payload.targetRuntimeSessionId, payload.sessionControlCommand])
    }

    async function rootLinks(pad: Scratchpad) {
      const { rows } = await pool.query<{ id: string; status: string }>(
        "SELECT id, status FROM bot_runtime_session_links WHERE workspace_id = $1 AND root_stream_id = $2",
        [pad.workspace, pad.root]
      )
      return rows
    }

    async function commandEvents(pad: Scratchpad) {
      const { rows } = await pool.query<{ event_type: string; command_id: string; error: string | null }>(
        `SELECT event_type, payload->>'commandId' AS command_id, payload->>'error' AS error
         FROM stream_events WHERE stream_id = $1 AND event_type LIKE 'command_%' ORDER BY sequence`,
        [pad.root]
      )
      return rows
    }

    test("should offer the owner the starter's /model and /thinking with its suggestions, as the starter lists them, when no session exists", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, contract)

      const offered = await runtimeCommandInfos(pad)

      expect(offered).toEqual([
        expect.objectContaining({ name: "model", args: [expect.objectContaining({ suggestions: modelSuggestions })] }),
        expect.objectContaining({
          name: "thinking",
          args: [expect.objectContaining({ suggestions: [{ value: "low" }, { value: "high" }] })],
        }),
      ])
      expect(await listSessionStarters(pool, { workspaceId: pad.workspace, ownerUserId: pad.owner })).toEqual([
        expect.objectContaining({ botId: pad.bot, commands: offered }),
      ])
    })

    test("should link one session for the starter and queue each command on it when the owner runs commands before the session exists", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, contract)

      const model = await dispatch(pad, "/model sonnet")
      const link = (await activeRootLink(pad))!
      const offeredOnUnstartedLink = (await runtimeCommandInfos(pad)).map((command) => command.name)
      const thinking = await dispatch(pad, "/thinking high")

      const target = {
        status: "pending",
        trigger: "session-control",
        target_instance_id: link.instanceId,
        target_runtime_session_id: link.runtimeSessionId,
      }
      expect({
        dispatched: [model.status, thinking.status],
        link,
        links: await rootLinks(pad),
        offeredOnUnstartedLink,
        invocations: await commandInvocations(pad),
        hints: await availableHints(pad),
        startable: await startable(pad),
      }).toEqual({
        dispatched: [202, 202],
        link: expect.objectContaining({
          instanceId: expect.stringMatching(/^brsi_/),
          runtimeSessionId: expect.stringMatching(/^brss_/),
          linkedBy: pad.owner,
          metadata: { starterInstanceId: STARTER },
        }),
        links: [{ id: link.id, status: "active" }],
        offeredOnUnstartedLink: ["model", "thinking"],
        invocations: [
          { ...target, command: "model" },
          { ...target, command: "thinking" },
        ],
        hints: [
          [link.runtimeSessionId, "model"],
          [link.runtimeSessionId, "thinking"],
        ],
        startable: {
          data: [expect.objectContaining({ instanceId: link.instanceId, runtimeSessionId: link.runtimeSessionId })],
        },
      })
    })

    test("should fail a command waiting on a session whose start fails", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, contract)
      const { commandId } = await dispatch(pad, "/model sonnet")
      const link = (await activeRootLink(pad))!

      await failStart(pad, link, "T3 Code is not installed on this machine.")

      expect({
        invocations: (await commandInvocations(pad)).map((row) => row.status),
        events: await commandEvents(pad),
      }).toEqual({
        invocations: ["cancelled"],
        events: [
          { event_type: "command_dispatched", command_id: commandId!, error: null },
          { event_type: "command_failed", command_id: commandId!, error: "The session could not start." },
        ],
      })
    })

    test("should keep offering the starter's commands while the started session advertises none yet", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, contract)
      await dispatch(pad, "/model sonnet")
      const link = (await activeRootLink(pad))!

      await postPresence(pad, {
        instanceId: link.instanceId,
        runtimeSessionId: link.runtimeSessionId,
        capabilities: {},
      })

      expect((await runtimeCommandInfos(pad)).map((command) => command.name)).toEqual(["model", "thinking"])
    })

    test("should fail a command waiting on the session when the owner removes the scratchpad's agent", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, contract)
      const { commandId } = await dispatch(pad, "/model sonnet")

      await service().setScratchpadAgent({
        workspaceId: pad.workspace,
        rootStreamId: pad.root,
        userId: pad.owner,
        botId: null,
        model: null,
      })

      expect({
        link: await activeRootLink(pad),
        invocations: (await commandInvocations(pad)).map((row) => row.status),
        events: await commandEvents(pad),
      }).toEqual({
        link: null,
        invocations: ["cancelled"],
        events: [
          { event_type: "command_dispatched", command_id: commandId!, error: null },
          { event_type: "command_failed", command_id: commandId!, error: "The session ended before the command ran." },
        ],
      })
    })

    test("should offer nothing and link no session when the starter advertises no session commands", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, { ...STARTER_CAPABILITIES, modelSuggestions })

      expect({
        offered: await runtimeCommandInfos(pad),
        dispatched: (await dispatch(pad, "/model sonnet")).status,
        links: await rootLinks(pad),
      }).toEqual({ offered: [], dispatched: 404, links: [] })
    })

    test("should offer a member who is not the owner nothing before a session exists", async () => {
      const pad = await seedScratchpad()
      await postStarter(pad, STARTER, contract)
      const member = (await addTestMember(pool, pad.workspace, `workos-${crypto.randomUUID()}`)).id
      await StreamMemberRepository.insert(pool, pad.workspace, pad.root, member)

      expect({
        member: await runtimeCommandInfos(pad, member),
        dispatched: (await dispatch(pad, "/model sonnet", member)).status,
        links: await rootLinks(pad),
        owner: (await runtimeCommandInfos(pad)).map((command) => command.name),
      }).toEqual({ member: [], dispatched: 404, links: [], owner: ["model", "thinking"] })
    })
  })
})
