import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { BotInvocationCapabilities, type BotInvocationCapability } from "@threahq/types"
import { botRuntimeServiceFor, seedBotRuntimeFixture, testContentJson, type BotRuntimeFixture } from "./setup"
import { BotRuntimeSessionLinkRepository } from "../../src/features/bot-runtimes"
import { MessageRepository } from "../../src/features/messaging"
import { botRuntimeSessionLinkId, messageId } from "../../src/lib/id"

const { ACTIVE_SCRATCHPAD, REACTION } = BotInvocationCapabilities
const THUMBS_UP = ":+1:"
const HEART = ":heart:"
const REACTING_INSTANCE = "reacting-instance"
const PLAIN_INSTANCE = "plain-instance"
const REACTING_SESSION = "reacting-session"

describe("reaction invocations", () => {
  let fixture: BotRuntimeFixture
  let pool: Pool
  let workspace: string
  let root: string
  let author: string
  let bot: string
  const service = () => botRuntimeServiceFor(pool)

  beforeAll(async () => {
    fixture = await seedBotRuntimeFixture({
      label: "reaction_invocations",
      instanceIds: [REACTING_INSTANCE, PLAIN_INSTANCE],
    })
    ;({ pool, workspace, stream: root, author, bot } = fixture)
    await pool.query(
      "UPDATE bot_runtime_instances SET capabilities = '{\"supportsReactions\": true}' WHERE workspace_id = $1 AND instance_id = $2",
      [workspace, REACTING_INSTANCE]
    )
  }, 30_000)

  afterAll(async () => {
    await fixture?.cleanup()
  }, 30_000)

  beforeEach(async () => {
    await pool.query("DELETE FROM bot_invocations WHERE workspace_id = $1", [workspace])
    await pool.query("DELETE FROM bot_runtime_session_links WHERE workspace_id = $1", [workspace])
    await pool.query("DELETE FROM outbox")
    await pool.query("DELETE FROM messages WHERE workspace_id = $1", [workspace])
    await pool.query("DELETE FROM streams WHERE workspace_id = $1 AND id <> $2", [workspace, root])
  })

  let sequence = 0n
  function insertMessage(params: { streamId?: string; authorType: "bot" | "user"; markdown: string }) {
    sequence += 1n
    return MessageRepository.insert(pool, {
      workspaceId: workspace,
      id: messageId(),
      streamId: params.streamId ?? root,
      sequence,
      authorId: params.authorType === "bot" ? bot : author,
      authorType: params.authorType,
      contentJson: testContentJson(params.markdown),
      contentMarkdown: params.markdown,
    })
  }

  const botMessage = (targetStreamId?: string) =>
    insertMessage({ streamId: targetStreamId, authorType: "bot", markdown: "Shipped the fix" })

  function linkSession(instanceId: string, runtimeSessionId: string, activeStreamId = root) {
    return BotRuntimeSessionLinkRepository.upsert(pool, {
      id: botRuntimeSessionLinkId(),
      workspaceId: workspace,
      botId: bot,
      runtimeKind: "openclaw",
      instanceId,
      runtimeSessionId,
      rootStreamId: root,
      activeStreamId,
      linkedBy: author,
    })
  }

  function react(message: { id: string }, change: "added" | "removed", emoji = THUMBS_UP, reactorId = author) {
    return service().recordReactionChange({
      workspaceId: workspace,
      messageId: message.id,
      emoji,
      reactorId,
      change,
    })
  }

  function claim(supportedCapabilities: BotInvocationCapability[], runtimeSessionId = REACTING_SESSION) {
    return service().claimNextInvocation({
      workspaceId: workspace,
      botId: bot,
      instanceId: REACTING_INSTANCE,
      runtimeSessionId,
      runtimeKind: "openclaw",
      claimToken: `claim-${crypto.randomUUID()}`,
      supportedCapabilities,
      claimTtlSeconds: 60,
    })
  }

  const event = (action: "added" | "removed", emoji = THUMBS_UP) => ({
    action,
    emoji,
    reactorId: author,
    reactorName: null,
  })

  async function reactionRows() {
    const result = await pool.query<{
      status: string
      cancellation_reason: string | null
      metadata: unknown
    }>(
      "SELECT status, cancellation_reason, metadata FROM bot_invocations WHERE workspace_id = $1 AND trigger = 'reaction' ORDER BY created_at, id",
      [workspace]
    )
    return result.rows.map((row) => ({
      status: row.status,
      cancellationReason: row.cancellation_reason,
      events: (row.metadata as { reaction: { events: unknown[] } }).reaction.events,
    }))
  }

  async function reactionInvocationIds() {
    const result = await pool.query<{ id: string }>(
      "SELECT id FROM bot_invocations WHERE workspace_id = $1 AND trigger = 'reaction' ORDER BY created_at, id",
      [workspace]
    )
    return result.rows.map((row) => row.id)
  }

  async function outboxInvocationIds(eventType: string) {
    const result = await pool.query<{ invocation_id: string }>(
      "SELECT payload ->> 'invocationId' AS invocation_id FROM outbox WHERE event_type = $1",
      [eventType]
    )
    return result.rows.map((row) => row.invocation_id)
  }

  test("should queue one targeted reaction invocation when a human reacts to the bot's message in a linked scratchpad", async () => {
    await linkSession(REACTING_INSTANCE, REACTING_SESSION)
    const message = await botMessage()

    await react(message, "added")

    const { rows } = await pool.query(
      `SELECT id, status, required_capability, prompt_markdown, author_user_id, root_stream_id, active_stream_id,
              response_stream_id, source_message_id, target_instance_id, target_runtime_session_id, metadata
       FROM bot_invocations WHERE workspace_id = $1 AND trigger = 'reaction'`,
      [workspace]
    )
    expect(rows).toEqual([
      {
        id: expect.any(String),
        status: "pending",
        required_capability: "reaction",
        prompt_markdown: "Shipped the fix",
        author_user_id: author,
        root_stream_id: root,
        active_stream_id: root,
        response_stream_id: root,
        source_message_id: message.id,
        target_instance_id: REACTING_INSTANCE,
        target_runtime_session_id: REACTING_SESSION,
        metadata: { reaction: { events: [event("added")] } },
      },
    ])
    expect(await outboxInvocationIds("bot_invocation:available")).toEqual([rows[0].id])
  })

  test("should coalesce a second reaction into the same pending invocation without a second nudge", async () => {
    await linkSession(REACTING_INSTANCE, REACTING_SESSION)
    const message = await botMessage()

    await react(message, "added", THUMBS_UP)
    await react(message, "added", HEART)

    expect(await reactionRows()).toEqual([
      { status: "pending", cancellationReason: null, events: [event("added", THUMBS_UP), event("added", HEART)] },
    ])
    expect(await outboxInvocationIds("bot_invocation:available")).toEqual(await reactionInvocationIds())
  })

  test("should cancel the pending invocation when its only reaction is removed before delivery", async () => {
    await linkSession(REACTING_INSTANCE, REACTING_SESSION)
    const message = await botMessage()

    await react(message, "added")
    await react(message, "removed")

    expect(await reactionRows()).toEqual([
      { status: "cancelled", cancellationReason: "routing_changed", events: [event("added")] },
    ])
    expect(await outboxInvocationIds("bot_invocation:cancelled")).toEqual(await reactionInvocationIds())
    expect(await claim([REACTION])).toBeNull()
  })

  test("should wake the session the scratchpad is linked to now, not the one it was linked to when the reaction queued", async () => {
    await linkSession(REACTING_INSTANCE, REACTING_SESSION)
    const message = await botMessage()
    await react(message, "added", THUMBS_UP)

    await linkSession(REACTING_INSTANCE, "relinked-session")
    await react(message, "added", HEART)

    expect(await claim([REACTION], REACTING_SESSION)).toBeNull()
    expect(await claim([REACTION], "relinked-session")).toMatchObject({
      trigger: "reaction",
      metadata: { reaction: { events: [event("added", THUMBS_UP), event("added", HEART)] } },
    })
  })

  test("should not queue anything when the linked runtime does not advertise reaction support", async () => {
    await linkSession(PLAIN_INSTANCE, "plain-session")
    const message = await botMessage()

    await react(message, "added")

    expect(await reactionRows()).toEqual([])
  })

  test("should hand the reaction invocation only to a claim that asks for the reaction capability", async () => {
    await linkSession(REACTING_INSTANCE, REACTING_SESSION)
    const message = await botMessage()
    await react(message, "added")

    expect(await claim([ACTIVE_SCRATCHPAD])).toBeNull()
    expect(await claim([REACTION])).toMatchObject({ trigger: "reaction", sourceMessageId: message.id })
  })

  test("should survive route reconciliation of the bot's message but not its deletion", async () => {
    await linkSession(REACTING_INSTANCE, REACTING_SESSION)
    const message = await botMessage()
    await react(message, "added")

    await service().reconcileInvocationSource({ workspaceId: workspace, sourceMessageId: message.id })
    expect(await reactionRows()).toEqual([{ status: "pending", cancellationReason: null, events: [event("added")] }])

    await pool.query("UPDATE messages SET deleted_at = NOW(), revision = revision + 1 WHERE id = $1", [message.id])
    await service().cancelInvocationsForDeletedSource({ workspaceId: workspace, sourceMessageId: message.id })
    expect(await reactionRows()).toEqual([
      { status: "cancelled", cancellationReason: "source_deleted", events: [event("added")] },
    ])
  })
})
