import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { seedBotRuntimeFixture, testContentJson, type BotRuntimeFixture, botRuntimeServiceFor } from "./setup"
import { BotRuntimeSessionLinkRepository } from "../../src/features/bot-runtimes"
import { MessageRepository } from "../../src/features/messaging"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { botRuntimeSessionLinkId, messageId, streamId } from "../../src/lib/id"

describe("briefRuntimeSession", () => {
  let fixture: BotRuntimeFixture
  let pool: Pool
  let workspace: string
  let root: string
  let author: string
  let bot: string
  const service = () => botRuntimeServiceFor(pool)

  beforeAll(async () => {
    fixture = await seedBotRuntimeFixture({
      label: "session_brief",
      instanceIds: ["target-instance", "sibling-instance"],
    })
    ;({ pool, workspace, stream: root, author, bot } = fixture)
  }, 30_000)

  afterAll(async () => {
    await fixture?.cleanup()
  }, 30_000)

  beforeEach(async () => {
    await pool.query("DELETE FROM bot_invocations WHERE workspace_id = $1", [workspace])
    await pool.query("DELETE FROM bot_runtime_session_links WHERE workspace_id = $1", [workspace])
    await pool.query("DELETE FROM messages WHERE stream_id = $1", [root])
    await pool.query("DELETE FROM streams WHERE workspace_id = $1 AND id <> $2", [workspace, root])
  })

  let sequence = 0n
  async function anchorMessage(markdown = "anchor message") {
    sequence += 1n
    return MessageRepository.insert(pool, {
      workspaceId: workspace,
      id: messageId(),
      streamId: root,
      sequence,
      authorId: author,
      authorType: "user",
      contentJson: testContentJson(markdown),
      contentMarkdown: markdown,
    })
  }

  async function attachThread(instanceId: string, runtimeSessionId: string) {
    const anchor = await anchorMessage()
    const attached = await service().attachRuntimeSessionToThread({
      workspaceId: workspace,
      botId: bot,
      ownerUserId: author,
      runtimeKind: "openclaw",
      instanceId,
      runtimeSessionId,
      rootStreamId: root,
      anchorId: anchor.id,
      displayName: "Sub work",
      traits: ["active-scratchpad"],
    })
    return { ...attached, anchor }
  }

  test("briefs the thread session on its anchor message and writes no message of its own", async () => {
    const { link, stream: thread, anchor } = await attachThread("target-instance", "target-session")

    const briefed = await service().briefRuntimeSession({
      workspaceId: workspace,
      botId: bot,
      ownerUserId: author,
      instanceId: "target-instance",
      runtimeSessionId: "target-session",
      contentMarkdown: "brief content",
    })

    expect(briefed).not.toBeNull()
    expect(briefed!.invocation).toMatchObject({
      workspaceId: workspace,
      rootStreamId: root,
      activeStreamId: root,
      sourceMessageId: anchor.id,
      responseStreamId: thread.id,
      actorType: "bot",
      actorId: bot,
      trigger: "brief",
      requiredCapability: "active-scratchpad",
      status: "pending",
      promptMarkdown: "brief content",
      authorUserId: author,
      targetInstanceId: link.instanceId,
      targetRuntimeSessionId: link.runtimeSessionId,
    })

    const written = await pool.query<{ count: string }>("SELECT count(*)::text FROM messages WHERE stream_id = $1", [
      thread.id,
    ])
    expect(written.rows[0]!.count).toBe("0")
  })

  test("the targeted runtime claims a brief, keeps the caller's prompt, and completes it", async () => {
    await attachThread("target-instance", "target-session")
    const briefed = await service().briefRuntimeSession({
      workspaceId: workspace,
      botId: bot,
      ownerUserId: author,
      instanceId: "target-instance",
      runtimeSessionId: "target-session",
      contentMarkdown: "brief content",
    })
    expect(briefed).not.toBeNull()

    const claimed = await service().claimNextInvocation({
      workspaceId: workspace,
      botId: bot,
      runtimeKind: "openclaw",
      instanceId: "target-instance",
      runtimeSessionId: "target-session",
      claimToken: "claim-target",
      claimTtlSeconds: 60,
      supportedCapabilities: ["active-scratchpad"],
    })
    expect(claimed).toMatchObject({ id: briefed!.invocation.id, status: "claimed", promptMarkdown: "brief content" })

    const pin = await pool.query<{ claimed_source_message_revision: number | null }>(
      "SELECT claimed_source_message_revision FROM bot_invocations WHERE workspace_id = $1 AND id = $2",
      [workspace, briefed!.invocation.id]
    )
    const revision = pin.rows[0]!.claimed_source_message_revision
    expect(revision).not.toBeNull()

    const completed = await service().completeInvocation({
      workspaceId: workspace,
      botId: bot,
      invocationId: briefed!.invocation.id,
      instanceId: "target-instance",
      claimToken: "claim-target",
      sourceRevision: revision!,
    })
    expect(completed).toMatchObject({ id: briefed!.invocation.id, status: "completed" })
  })

  test("the brief waits on a locked link so a concurrent end cannot strand it", async () => {
    await attachThread("target-instance", "target-session")
    const holder = await pool.connect()
    let settled = false
    try {
      await holder.query("BEGIN")
      await holder.query(
        "SELECT id FROM bot_runtime_session_links WHERE workspace_id = $1 AND runtime_session_id = $2 FOR UPDATE",
        [workspace, "target-session"]
      )
      const brief = service()
        .briefRuntimeSession({
          workspaceId: workspace,
          botId: bot,
          ownerUserId: author,
          instanceId: "target-instance",
          runtimeSessionId: "target-session",
          contentMarkdown: "brief content",
        })
        .then((result) => {
          settled = true
          return result
        })
      await new Promise((resolve) => setTimeout(resolve, 250))
      expect(settled).toBe(false)
      await holder.query("ROLLBACK")
      expect(await brief).not.toBeNull()
    } finally {
      holder.release()
    }
  })

  test("refuses a second brief carrying a different prompt for the same anchor", async () => {
    await attachThread("target-instance", "target-session")
    const first = await service().briefRuntimeSession({
      workspaceId: workspace,
      botId: bot,
      ownerUserId: author,
      instanceId: "target-instance",
      runtimeSessionId: "target-session",
      contentMarkdown: "brief content",
    })

    await expect(
      service().briefRuntimeSession({
        workspaceId: workspace,
        botId: bot,
        ownerUserId: author,
        instanceId: "target-instance",
        runtimeSessionId: "target-session",
        contentMarkdown: "a different brief",
      })
    ).rejects.toMatchObject({ status: 409, code: "BRIEF_SOURCE_ALREADY_INVOKED" })

    const stored = await pool.query<{ prompt_markdown: string }>(
      "SELECT prompt_markdown FROM bot_invocations WHERE workspace_id = $1",
      [workspace]
    )
    expect(stored.rows.map((row) => row.prompt_markdown)).toEqual(["brief content"])
    expect(first!.invocation.promptMarkdown).toBe("brief content")
  })

  describe("opening a thread from a root-linked session", () => {
    const brief = {
      instanceId: "target-instance",
      runtimeSessionId: "rootlinked-session",
      contentMarkdown: "brief content",
    }

    async function linkRoot() {
      return BotRuntimeSessionLinkRepository.upsert(pool, {
        id: botRuntimeSessionLinkId(),
        workspaceId: workspace,
        botId: bot,
        runtimeKind: "openclaw",
        instanceId: brief.instanceId,
        runtimeSessionId: brief.runtimeSessionId,
        rootStreamId: root,
        activeStreamId: root,
        linkedBy: author,
      })
    }

    const briefWith = (thread: { anchorId: string; displayName: string }, overrides: Partial<typeof brief> = {}) =>
      service().briefRuntimeSession({
        workspaceId: workspace,
        botId: bot,
        ownerUserId: author,
        ...brief,
        ...overrides,
        thread,
      })

    async function listThreads() {
      const rows = await pool.query<{
        id: string
        parent_stream_id: string
        parent_anchor_id: string
        created_by: string
      }>(
        "SELECT id, parent_stream_id, parent_anchor_id, created_by FROM streams WHERE workspace_id = $1 AND type = 'thread'",
        [workspace]
      )
      return rows.rows
    }

    test("creates the thread as the bot and answers into it", async () => {
      const link = await linkRoot()
      const anchor = await anchorMessage("/spawn t3code review")

      const briefed = await briefWith({ anchorId: anchor.id, displayName: "review" })

      const threads = await listThreads()
      expect(threads).toEqual([
        { id: expect.any(String), parent_stream_id: root, parent_anchor_id: anchor.id, created_by: bot },
      ])
      expect(briefed!.invocation).toMatchObject({
        workspaceId: workspace,
        rootStreamId: root,
        activeStreamId: root,
        sourceMessageId: anchor.id,
        responseStreamId: threads[0]!.id,
        actorId: bot,
        trigger: "brief",
        requiredCapability: "active-scratchpad",
        status: "pending",
        promptMarkdown: "brief content",
        authorUserId: author,
        targetInstanceId: link.instanceId,
        targetRuntimeSessionId: link.runtimeSessionId,
      })
    })

    test("concurrent briefs on one anchor resolve to one invocation and one thread", async () => {
      await linkRoot()
      const anchor = await anchorMessage()
      const thread = { anchorId: anchor.id, displayName: "review" }

      const briefed = await Promise.all([briefWith(thread), briefWith(thread), briefWith(thread)])

      const [first] = briefed
      expect(briefed.map((result) => result!.invocation.id)).toEqual(Array(3).fill(first!.invocation.id))
      expect((await listThreads()).map(({ id }) => id)).toEqual([first!.invocation.responseStreamId])
    })

    test("refuses an anchor whose thread another session is linked to", async () => {
      const { anchor } = await attachThread("sibling-instance", "sibling-session")
      await linkRoot()

      await expect(briefWith({ anchorId: anchor.id, displayName: "review" })).rejects.toMatchObject({
        status: 409,
        code: "THREAD_SESSION_EXISTS",
      })
      const invocations = await pool.query("SELECT id FROM bot_invocations WHERE workspace_id = $1", [workspace])
      expect(invocations.rows).toEqual([])
    })

    test("refuses an anchor that lives in another stream", async () => {
      await linkRoot()
      const otherStream = streamId()
      await pool.query(
        "INSERT INTO streams (id, workspace_id, type, visibility, created_by) VALUES ($1, $2, 'scratchpad', 'private', $3)",
        [otherStream, workspace, author]
      )
      const foreign = await MessageRepository.insert(pool, {
        workspaceId: workspace,
        id: messageId(),
        streamId: otherStream,
        sequence: 1n,
        authorId: author,
        authorType: "user",
        contentJson: testContentJson("elsewhere"),
        contentMarkdown: "elsewhere",
      })

      await expect(briefWith({ anchorId: foreign.id, displayName: "review" })).rejects.toMatchObject({
        status: 400,
        code: "BRIEF_ANCHOR_INVALID",
      })
      expect(await listThreads()).toEqual([])
    })
  })

  describe("against an end-to-end encrypted root", () => {
    let e2eFixture: BotRuntimeFixture
    let e2ePool: Pool
    let e2eWorkspace: string
    let e2eRoot: string
    let e2eAuthor: string
    let e2eBot: string

    beforeAll(async () => {
      e2eFixture = await seedBotRuntimeFixture({ label: "session_brief_e2e", instanceIds: ["e2e-instance"] })
      ;({ pool: e2ePool, workspace: e2eWorkspace, stream: e2eRoot, author: e2eAuthor, bot: e2eBot } = e2eFixture)
    }, 30_000)

    afterAll(async () => {
      await e2eFixture?.cleanup()
    }, 30_000)

    test("refuses with 400 E2E_STREAM_PLAINTEXT_UNSUPPORTED and writes nothing", async () => {
      const anchor = await MessageRepository.insert(e2ePool, {
        workspaceId: e2eWorkspace,
        id: messageId(),
        streamId: e2eRoot,
        sequence: 1n,
        authorId: e2eAuthor,
        authorType: "user",
        contentJson: testContentJson("anchor"),
        contentMarkdown: "anchor",
      })
      await botRuntimeServiceFor(e2ePool).attachRuntimeSessionToThread({
        workspaceId: e2eWorkspace,
        botId: e2eBot,
        ownerUserId: e2eAuthor,
        runtimeKind: "openclaw",
        instanceId: "e2e-instance",
        runtimeSessionId: "e2e-session",
        rootStreamId: e2eRoot,
        anchorId: anchor.id,
        displayName: "Sub work",
        traits: ["active-scratchpad"],
      })
      // Encrypted after the attach: attach refuses an E2E root outright, so this
      // is the sequence that actually reaches the brief with one — a scratchpad
      // the owner turned on encryption for while its thread session was running.
      await E2eStreamsRepository.markStreamE2e(e2ePool, {
        streamId: e2eRoot,
        workspaceId: e2eWorkspace,
        ownerUserId: e2eAuthor,
        ownerUserKeyId: "e2ek_test",
      })

      await expect(
        botRuntimeServiceFor(e2ePool).briefRuntimeSession({
          workspaceId: e2eWorkspace,
          botId: e2eBot,
          ownerUserId: e2eAuthor,
          instanceId: "e2e-instance",
          runtimeSessionId: "e2e-session",
          contentMarkdown: "brief content",
        })
      ).rejects.toMatchObject({ status: 400, code: "E2E_STREAM_PLAINTEXT_UNSUPPORTED" })

      const invocations = await e2ePool.query<{ count: string }>(
        "SELECT count(*)::text FROM bot_invocations WHERE workspace_id = $1",
        [e2eWorkspace]
      )
      expect(invocations.rows[0]!.count).toBe("0")
    })
  })
})
