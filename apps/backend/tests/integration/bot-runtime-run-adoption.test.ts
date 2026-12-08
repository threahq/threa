import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { Server } from "socket.io"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { botRuntimeServiceFor, seedBotRuntimeFixture, withTransaction, type BotRuntimeFixture } from "./setup"
import { AgentSessionRepository } from "../../src/features/agents"
import { BotInvocationRepository, BotRuntimeSessionLinkRepository } from "../../src/features/bot-runtimes"
import { BotChannelService } from "../../src/features/api-keys"
import { createBotRuntimeWriteOps } from "../../src/features/public-api/runtime-write-ops"
import { botRuntimeSessionLinkId } from "../../src/lib/id"

describe("runtime run adoption", () => {
  let fixture: BotRuntimeFixture
  const io = new Server()
  const service = () => botRuntimeServiceFor(fixture.pool)
  const params = (request = "attachment-one") => ({
    workspaceId: fixture.workspace,
    botId: fixture.bot,
    instanceId: "runtime-one",
    runtimeSessionId: "session-one",
    responseStreamId: fixture.stream,
    externalRunId: "external-run",
    attachmentRequestId: request,
    claimToken: crypto.randomUUID(),
    claimTtlSeconds: 60,
  })
  const writes = () =>
    createBotRuntimeWriteOps({
      pool: fixture.pool,
      io,
      botRuntimeService: service(),
      botChannelService: new BotChannelService({ pool: fixture.pool }),
    })

  beforeAll(async () => {
    fixture = await seedBotRuntimeFixture({ label: "runtime_adoption", instanceIds: ["runtime-one"] })
  })
  afterAll(async () => {
    await fixture?.cleanup()
  })
  beforeEach(async () => {
    await fixture.pool.query(
      "DELETE FROM agent_session_steps WHERE session_id IN (SELECT id FROM agent_sessions WHERE workspace_id = $1)",
      [fixture.workspace]
    )
    for (const table of [
      "agent_sessions",
      "bot_invocations",
      "bot_runtime_session_links",
      "stream_events",
      "e2e_streams",
    ]) {
      await fixture.pool.query(`DELETE FROM ${table} WHERE workspace_id = $1`, [fixture.workspace])
    }
    await fixture.pool.query("UPDATE streams SET archived_at = NULL WHERE workspace_id = $1", [fixture.workspace])
    await BotRuntimeSessionLinkRepository.upsert(fixture.pool, {
      id: botRuntimeSessionLinkId(),
      workspaceId: fixture.workspace,
      botId: fixture.bot,
      runtimeKind: "t3code",
      instanceId: "runtime-one",
      runtimeSessionId: "session-one",
      rootStreamId: fixture.stream,
      activeStreamId: fixture.stream,
      linkedBy: fixture.author,
    })
  })

  test("should create a source-less visible session and one durable start for concurrent requests", async () => {
    const [first, second, alias] = await Promise.all([
      service().adoptRuntimeRun(params()),
      service().adoptRuntimeRun(params()),
      service().adoptRuntimeRun(params("attachment-two")),
    ])
    expect([second.id, alias.id]).toEqual([first.id, first.id])
    expect(first).toMatchObject({
      trigger: "runtime-origin",
      sourceMessageId: null,
      status: "claimed",
      claimedSourceMessageRevision: 0,
    })
    expect(await AgentSessionRepository.findById(fixture.pool, fixture.workspace, first.id)).toMatchObject({
      id: first.id,
      triggerMessageId: null,
      status: "running",
      streamId: fixture.stream,
    })
    const events = await fixture.pool.query("SELECT event_type, payload FROM stream_events WHERE workspace_id = $1", [
      fixture.workspace,
    ])
    expect(events.rows).toEqual([
      {
        event_type: "agent_session:started",
        payload: expect.objectContaining({ sessionId: first.id, triggerMessageId: null }),
      },
    ])
    const remaining = await fixture.pool.query("SELECT id FROM messages WHERE workspace_id = $1", [fixture.workspace])
    expect(remaining.rows).toEqual([])
  })

  test("should recover an expired attachment with a fresh claim and fence the old token", async () => {
    const old = await service().adoptRuntimeRun(params())
    await fixture.pool.query(
      "UPDATE bot_invocations SET claim_expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [old.id]
    )
    const recovered = await service().adoptRuntimeRun(params())
    expect(recovered).toMatchObject({ id: old.id, status: "claimed", attempts: 2 })
    expect(recovered.claimToken).not.toBe(old.claimToken)
    expect(
      await withTransaction(fixture.pool, (db) =>
        service().findActiveClaimForUpdate(db, {
          workspaceId: fixture.workspace,
          botId: fixture.bot,
          invocationId: old.id,
          instanceId: "runtime-one",
          claimToken: old.claimToken!,
        })
      )
    ).toBeNull()
  })

  test("should roll back adoption while another session owns this bot's stream", async () => {
    await AgentSessionRepository.insertRunningOrSkip(fixture.pool, {
      id: "session_other_work",
      workspaceId: fixture.workspace,
      streamId: fixture.stream,
      personaId: fixture.bot,
      triggerMessageId: "msg_other",
      initialSequence: 0n,
    })
    await expect(service().adoptRuntimeRun(params())).rejects.toMatchObject({ code: "RUNTIME_ATTACHMENT_SESSION_BUSY" })
    const remaining = await fixture.pool.query("SELECT id FROM bot_invocations WHERE workspace_id = $1", [
      fixture.workspace,
    ])
    expect(remaining.rows).toEqual([])
  })

  test("should reject callbacks when a link is replaced by another runtime identity", async () => {
    const invocation = await service().adoptRuntimeRun(params())
    await fixture.pool.query(
      "UPDATE bot_runtime_session_links SET instance_id = 'replacement' WHERE workspace_id = $1",
      [fixture.workspace]
    )
    await expect(
      writes().recordSteps({
        workspaceId: fixture.workspace,
        botId: fixture.bot,
        invocationId: invocation.id,
        instanceId: "runtime-one",
        claimToken: invocation.claimToken!,
        steps: [{ stepType: "thinking", content: "stale owner" }],
      })
    ).rejects.toMatchObject({ status: 404 })
  })

  test("should reject reusing an attachment identity for another external run", async () => {
    await service().adoptRuntimeRun(params())
    await expect(service().adoptRuntimeRun({ ...params(), externalRunId: "another-run" })).rejects.toMatchObject({
      code: "RUNTIME_ATTACHMENT_CONFLICT",
    })
  })

  test("should let link termination finish while renewal waits for its link lock", async () => {
    const invocation = await service().adoptRuntimeRun(params())
    const ending = await fixture.pool.connect()
    const renewing = await fixture.pool.connect()
    let renewal: Promise<unknown> | undefined
    try {
      await ending.query("BEGIN")
      await renewing.query("BEGIN")
      await BotRuntimeSessionLinkRepository.endActiveByRuntimeSession(ending, params())
      const {
        rows: [{ pid }],
      } = await renewing.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
      renewal = service().renewInvocationClaimInTransaction(renewing, {
        ...params(),
        invocationId: invocation.id,
        claimToken: invocation.claimToken!,
      })
      let waiting = false
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        const result = await ending.query<{ waiting: boolean }>(
          "SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = $1",
          [pid]
        )
        waiting = result.rows[0]?.waiting === true
        if (!waiting) await Bun.sleep(10)
      }
      expect(waiting).toBe(true)
      await BotInvocationRepository.cancelActiveByTargetRuntimeSession(ending, params())
      await ending.query("COMMIT")
      expect(await renewal).toBeNull()
      await renewing.query("COMMIT")
    } finally {
      await ending.query("ROLLBACK")
      await renewal?.catch(() => undefined)
      await renewing.query("ROLLBACK")
      ending.release()
      renewing.release()
    }
  })

  test("should reject encrypted adoption before writing any session", async () => {
    await E2eStreamsRepository.markStreamE2e(fixture.pool, {
      streamId: fixture.stream,
      workspaceId: fixture.workspace,
      ownerUserId: fixture.author,
      ownerUserKeyId: "key-owner",
    })
    await expect(service().adoptRuntimeRun(params())).rejects.toMatchObject({
      code: "ENCRYPTED_RUNTIME_ADOPTION_UNSUPPORTED",
    })
    const remaining = await fixture.pool.query("SELECT id FROM agent_sessions WHERE workspace_id = $1", [
      fixture.workspace,
    ])
    expect(remaining.rows).toEqual([])
  })
})
