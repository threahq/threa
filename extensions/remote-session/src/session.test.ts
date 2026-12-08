import { describe, expect, jest, spyOn, test } from "bun:test"
import { base64ToBytes, bytesToBase64, openMessageAsString, sealMessage } from "@threahq/bot-runtime-client"
import type {
  CreateDecisionRequestBody,
  DecisionRequest,
  BotRuntimeTransport,
  InvocationInputUpdate,
  ObserveClaimParams,
} from "@threahq/bot-runtime-client"
import {
  RemoteSession,
  buildSteerContent,
  claimCapabilitiesFor,
  formatInvocationContent,
  isSessionControlInvocation,
  parseSessionControlCommand,
  type DeliveredTurn,
  type RemoteSessionDelegate,
  type RuntimeDescriptor,
  type SessionControlActuator,
  type SessionControlInvocationContext,
} from "./session"
import type { DownloadedAttachment } from "./attachments"
import type { RemoteSessionConfig } from "./identity"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ThreaApiError, type ClaimedInvocation, type ThreaClient } from "./client"
import { fireIdleTimeout, flush, gate } from "./session.test-support"

function makeConfig(overrides?: Partial<RemoteSessionConfig>): RemoteSessionConfig {
  return {
    baseUrl: "https://app.threa.io",
    workspaceId: "ws_1",
    apiKey: "threa_bk_test",
    displayName: "Test Runtime - test",
    instanceId: "rt-test",
    runtimeSessionId: "rts-test",
    permissionRelay: false,
    pollMs: 3000,
    idleTimeoutMs: 3_600_000,
    sealedFullTrace: true,
    keyScope: "host",
    traceMode: "headline",
    ...overrides,
  }
}

const RUNTIME: RuntimeDescriptor = {
  kind: "test-runtime",
  busyStatusText: "Working…",
  forwardedNote: "Forwarded to the runtime.",
  shutdownErrorMessage: "Test runtime shut down",
}

/** A ThreaClient stub that records the calls the send/timeout paths make. */
function makeFakeClient() {
  const calls = {
    sendMessage: [] as Array<{ streamId: string; body: Record<string, unknown> }>,
    invocationMessage: [] as Array<{ id: string; body: Record<string, unknown> }>,
    complete: [] as Array<{ id: string; body: Record<string, unknown> }>,
    fail: [] as Array<{ id: string; body: Record<string, unknown> }>,
  }
  const client = {
    adoptRuntimeRun: async (): Promise<import("./client").AdoptRuntimeRunResponse> => {
      throw new Error("unexpected adoption")
    },
    claim: async (): Promise<ClaimedInvocation | null> => null,
    sendMessage: async (streamId: string, body: Record<string, unknown>) => {
      calls.sendMessage.push({ streamId, body })
    },
    sendInvocationMessage: async (id: string, body: Record<string, unknown>) => {
      calls.invocationMessage.push({ id, body })
    },
    complete: async (id: string, body: Record<string, unknown>) => {
      calls.complete.push({ id, body })
    },
    fail: async (id: string, body: Record<string, unknown>) => {
      calls.fail.push({ id, body })
    },
    uploadAttachment: async () => {
      throw new Error("unexpected upload in test")
    },
    getStream: async () => ({ archivedAt: null, e2eEnabled: false }),
  }
  return { client: client as unknown as ThreaClient, calls }
}

function makeFakeTransport(onSync?: (params: ObserveClaimParams) => void | Promise<void>) {
  const presence: Record<string, unknown>[] = []
  const steps: Array<{ invocationId: string; frames: Array<{ stepType: string; content: string }> }> = []
  const observations = new Map<
    string,
    {
      params: ObserveClaimParams
      disposed: boolean
      unregistered: boolean
      update(update: InvocationInputUpdate, signal?: AbortSignal): Promise<"applied" | "restart-required">
      cancel(): Promise<void>
      lose(): Promise<void>
    }
  >()
  const transport = {
    connect: async () => {},
    disconnect: () => {},
    socketConnected: false,
    sendHello: () => {},
    recordSteps: async (
      invocationId: string,
      _claimToken: string,
      frames: Array<{ stepType: string; content: string }>
    ) => {
      steps.push({ invocationId, frames })
      return true
    },
    observeClaim: (params: ObserveClaimParams) => {
      const record = {
        params,
        disposed: false,
        unregistered: false,
        async update(update: InvocationInputUpdate, signal = new AbortController().signal) {
          return await params.callbacks.onInputUpdated(update, signal)
        },
        async cancel() {
          await params.callbacks.onCancelled()
        },
        async lose() {
          await params.callbacks.onClaimLost?.()
        },
      }
      observations.set(params.invocationId, record)
      return {
        sync: async () => {
          await onSync?.(params)
        },
        unregister: () => {
          record.unregistered = true
        },
        dispose: () => {
          record.disposed = true
        },
      }
    },
    updatePresence: async (body: Record<string, unknown>) => {
      presence.push(body)
    },
  }
  return {
    transport: transport as unknown as BotRuntimeTransport,
    presence,
    steps,
    observations,
  }
}

function makeSession(
  client: ThreaClient,
  transport: BotRuntimeTransport,
  delegate: Partial<RemoteSessionDelegate> = {}
): RemoteSession {
  return new RemoteSession({
    config: makeConfig(),
    client,
    delegate: { deliverTurn: async () => {}, ...delegate },
    runtime: RUNTIME,
    transport,
  })
}

/** Seed an in-flight turn through the production registration path. */
function seedInflight(session: RemoteSession, invocation: ClaimedInvocation, sentCount = 0): void {
  const route = (session as any).registerTurn(invocation)
  route.sentCount = sentCount
}

function makeInvocation(partial: Partial<ClaimedInvocation>): ClaimedInvocation {
  return {
    id: "binv_1",
    workspaceId: "ws_1",
    rootStreamId: "stream_root",
    activeStreamId: "stream_root",
    sourceMessageId: "src",
    sourceRevision: 1,
    responseStreamId: "stream_root",
    actor: { type: "bot", id: "bot_1", slug: "claude" },
    trigger: "active-scratchpad",
    requiredCapability: "active-scratchpad",
    promptMarkdown: "Do the thing",
    authorUserId: "user_1",
    mentionedActorSlugs: [],
    claimToken: "tok",
    claimExpiresAt: "2026-06-16T00:00:00.000Z",
    runtimeSessionId: "rts_1",
    metadata: {},
    ...partial,
  }
}

describe("parseSessionControlCommand", () => {
  test("reads name + args from structured command metadata", () => {
    const inv = makeInvocation({
      trigger: "session-control",
      promptMarkdown: "/model claude-opus-4-1",
      metadata: {
        command: { executionKind: "bot-runtime", id: "cmd_1", name: "model", args: "claude-opus-4-1" },
      },
    })
    expect(parseSessionControlCommand(inv)).toEqual({ name: "model", args: "claude-opus-4-1" })
  })

  test("falls back to parsing the prompt for a session-control invocation without metadata", () => {
    const inv = makeInvocation({ trigger: "session-control", promptMarkdown: "/model opus", metadata: {} })
    expect(parseSessionControlCommand(inv)).toEqual({ name: "model", args: "opus" })
  })

  test("returns null for a normal message even if it starts with a slash", () => {
    const inv = makeInvocation({ trigger: "active-scratchpad", promptMarkdown: "/not-a-command really", metadata: {} })
    expect(parseSessionControlCommand(inv)).toBeNull()
    expect(isSessionControlInvocation(inv)).toBe(false)
  })
})

describe("capability selection", () => {
  test("claims per mode: everything idle, queued-message withheld while held, control only when busy, plain messages for a running turn", () => {
    expect({
      idle: claimCapabilitiesFor("idle", { sessionControl: true }),
      held: claimCapabilitiesFor("idle", { sessionControl: true, held: true }),
      busy: claimCapabilitiesFor("busy", { sessionControl: true }),
      busyWithoutControl: claimCapabilitiesFor("busy"),
      runningTurn: claimCapabilitiesFor("running-turn", { sessionControl: true, held: true }),
    }).toEqual({
      idle: ["active-scratchpad", "mentionable", "queued-message", "session-control"],
      held: ["active-scratchpad", "mentionable", "session-control"],
      busy: ["session-control"],
      busyWithoutControl: [],
      runningTurn: ["active-scratchpad", "mentionable"],
    })
  })
})

describe("formatInvocationContent", () => {
  test("appends history but excludes the source message itself", () => {
    const content = formatInvocationContent(
      makeInvocation({
        promptMarkdown: "Now do Y",
        sourceMessageId: "src",
        context: {
          kind: "inline",
          messages: [
            {
              messageId: "m1",
              role: "user",
              authorId: "u",
              authorType: "user",
              authorDisplayName: "Alice",
              contentMarkdown: "did X",
              createdAt: "t1",
            },
            {
              messageId: "src",
              role: "user",
              authorId: "u",
              authorType: "user",
              authorDisplayName: "Alice",
              contentMarkdown: "Now do Y",
              createdAt: "t2",
            },
          ],
        },
      })
    )
    expect(content).toContain("Now do Y")
    expect(content).toContain("Earlier in this scratchpad")
    expect(content).toContain("- Alice: did X")
    // the source message must not be duplicated into the history block
    expect(content.match(/Now do Y/g)?.length).toBe(1)
  })
})

describe("RemoteSession.sendInterim", () => {
  test("posts an interim message to the turn's stream and keeps the request open", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    const invocation = makeInvocation({ id: "binv_send", responseStreamId: "stream_turn" })
    seedInflight(session, invocation)

    const res = await session.sendInterim(invocation.id, "halfway there")

    expect(res).toEqual({ ok: true, message: "sent" })
    // Invocation-bound, not stream-addressed: the claim decides where it lands.
    expect(calls.sendMessage).toEqual([])
    expect(calls.invocationMessage).toEqual([
      {
        id: "binv_send",
        body: {
          instanceId: "rt-test",
          claimToken: "tok",
          content: "halfway there",
          clientMessageId: "remote-send-binv_send-1",
          metadata: { "remote.invocationId": "binv_send", "remote.interim": "true" },
        },
      },
    ])
    // The turn is not completed, and the send is counted toward the idle-timeout policy.
    expect(calls.complete).toEqual([])
    expect(
      (session as unknown as { inflight: Map<string, { sentCount: number }> }).inflight.get("binv_send")?.sentCount
    ).toBe(1)
    ;(session as unknown as { clearInflight: (id: string) => void }).clearInflight("binv_send")
  })

  test("should keep the turn open past the idle timeout when it keeps sending progress", async () => {
    jest.useFakeTimers()
    const { client } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = new RemoteSession({
      config: makeConfig({ idleTimeoutMs: 1000 }),
      client,
      delegate: { deliverTurn: async () => {} },
      runtime: RUNTIME,
      transport,
    })
    try {
      seedInflight(session, makeInvocation({ id: "binv_chatty" }))
      jest.advanceTimersByTime(700)
      await session.sendInterim("binv_chatty", "still going")
      jest.advanceTimersByTime(700)
      await flush()

      expect(session.isInflight("binv_chatty")).toBe(true)
    } finally {
      await session.shutdown()
      jest.useRealTimers()
    }
  })

  // The idle timeout is queued like any other post: it cannot cut in front of a
  // send already on the wire, and a send behind it lands as a follow-up.
  test("a send queued behind the idle timeout's completion posts as a follow-up", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_race", responseStreamId: "stream_turn" }))

    let releaseCompletion: (() => void) | undefined
    const completionBlocked = new Promise<void>((resolve) => {
      releaseCompletion = resolve
    })
    ;(client as unknown as { complete: (id: string, body: Record<string, unknown>) => Promise<void> }).complete =
      async (id, body) => {
        await completionBlocked
        calls.complete.push({ id, body })
      }
    const timedOut = fireIdleTimeout(session, "binv_race")
    const sending = session.sendInterim("binv_race", "progress")
    releaseCompletion!()
    await timedOut
    const res = await sending

    expect(res.ok).toBe(true)
    expect(res.message).toContain("follow-up")
    expect(calls.invocationMessage[0]?.id).toBe("binv_race")
    // A second send is a new message even when its text matches the first: the
    // route must not retain a successful post as a retryable pending body.
    await session.sendInterim("binv_race", "progress")
    expect(calls.invocationMessage.map((call) => call.body.clientMessageId)).toEqual([
      "remote-send-binv_race-1",
      "remote-send-binv_race-2",
    ])
  })
})

describe("RemoteSession.onReplyTimeout", () => {
  test("posts the no-reply notice when the turn sent nothing", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_silent" }), 0)

    await fireIdleTimeout(session, "binv_silent")

    expect(calls.complete[0]?.body.finalMessageMarkdown).toContain("This Threa request closed without a reply")
    expect(calls.complete[0]?.body.noResponse).toBeUndefined()
    expect((session as unknown as { inflight: Map<string, unknown> }).inflight.has("binv_silent")).toBe(false)
  })

  test("closes silently when the turn already sent interim messages", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_progress" }), 2)

    await fireIdleTimeout(session, "binv_progress")

    expect(calls.complete[0]?.body.noResponse).toBe(true)
    expect(calls.complete[0]?.body.finalMessageMarkdown).toBeUndefined()
  })
})

describe("RemoteSession.endTurn", () => {
  const ended = async ({ sentCount, finalText }: { sentCount: number; finalText?: string }) => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_end" }), sentCount)
    const result = await session.endTurn("binv_end", finalText)
    return {
      result,
      finalMessageMarkdown: calls.complete[0]?.body.finalMessageMarkdown as string | undefined,
      noResponse: calls.complete[0]?.body.noResponse,
      completions: calls.complete.length,
      inflight: session.isInflight("binv_end"),
    }
  }

  test("posts the final assistant text as the reply when the turn sent nothing", async () => {
    expect(await ended({ sentCount: 0, finalText: "All done." })).toEqual({
      result: { ok: true, message: "sent", closedTurn: true },
      finalMessageMarkdown: "All done.",
      noResponse: undefined,
      completions: 1,
      inflight: false,
    })
  })

  test("closes silently when the final text is the no-response sentinel", async () => {
    expect(await ended({ sentCount: 0, finalText: "THREA_NO_RESPONSE\n" })).toEqual({
      result: { ok: true, message: "sent", closedTurn: true },
      finalMessageMarkdown: undefined,
      noResponse: true,
      completions: 1,
      inflight: false,
    })
  })
})

describe("RemoteSession empty output", () => {
  test("closes a reply that carried no words and no attachments as noResponse", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_empty" }))

    const res = await session.reply("binv_empty", "   ")

    expect({ ok: res.ok, closedTurn: res.closedTurn, body: calls.complete[0]?.body }).toEqual({
      ok: true,
      closedTurn: true,
      body: {
        instanceId: "rt-test",
        claimToken: "tok",
        sourceRevision: 1,
        noResponse: true,
        metadata: { "remote.invocationId": "binv_empty", "remote.instanceId": "rt-test" },
      },
    })
  })
})

describe("RemoteSession late delivery after completion", () => {
  /** Close a turn the way a normal reply does, so the session remembers its route. */
  async function replyAndClose(session: RemoteSession, invocation: ClaimedInvocation, text = "Done.") {
    seedInflight(session, invocation)
    return session.reply(invocation.id, text)
  }

  test("a late send posts a follow-up bound to the turn's own invocation and leaves the request closed", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    await replyAndClose(session, makeInvocation({ id: "binv_late", responseStreamId: "stream_turn" }))

    const res = await session.sendInterim("binv_late", "One more thought.")

    expect(res.ok).toBe(true)
    expect(res.message).toContain("follow-up")
    expect(calls.sendMessage).toEqual([])
    expect(calls.invocationMessage).toEqual([
      {
        id: "binv_late",
        body: {
          instanceId: "rt-test",
          claimToken: "tok",
          content: "One more thought.",
          clientMessageId: "remote-send-binv_late-1",
          metadata: { "remote.invocationId": "binv_late", "remote.followUp": "true" },
        },
      },
    ])
    expect(calls.complete).toHaveLength(1)
  })

  test("an exact repeat of the successful reply reports that success and posts nothing", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    await replyAndClose(session, makeInvocation({ id: "binv_repeat" }), "Done.")

    const again = await session.reply("binv_repeat", "Done.")

    expect(again).toEqual({ ok: true, message: "sent" })
    expect(calls.invocationMessage).toEqual([])
    expect(calls.complete).toHaveLength(1)
  })

  test("a turn stopped by /stop is not routable — the late reply fails honestly", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_stopped" }))

    await (
      session as unknown as { completeInterruptedTurns: (note: string) => Promise<void> }
    ).completeInterruptedTurns("Stopped by /stop.")
    const late = await session.reply("binv_stopped", "Late anyway.")

    expect(late.ok).toBe(false)
    expect(late.message).toContain("No open request")
    expect(calls.invocationMessage).toEqual([])
  })
})

describe("RemoteSession concurrent posts on one turn", () => {
  const asInternal = (session: RemoteSession) => session as unknown as { clearInflight: (id: string) => void }

  test("plaintext: identical sends started concurrently still reserve distinct ids", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_same", responseStreamId: "stream_turn" }))
    const blocked = gate()
    let attempts = 0
    ;(
      client as unknown as { sendInvocationMessage: (i: string, b: Record<string, unknown>) => Promise<void> }
    ).sendInvocationMessage = async (id, body) => {
      attempts += 1
      if (attempts === 1) await blocked.promise
      calls.invocationMessage.push({ id, body })
    }

    const first = session.sendInterim("binv_same", "same text")
    await tick()
    const second = session.sendInterim("binv_same", "same text")
    blocked.open()
    await Promise.all([first, second])

    expect(calls.invocationMessage.map((call) => call.body.clientMessageId)).toEqual([
      "remote-send-binv_same-1",
      "remote-send-binv_same-2",
    ])
    asInternal(session).clearInflight("binv_same")
  })
})

/** Resolve on the next macrotask, so a queued route task has actually started. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// Completion is a state, not a gap. While it is on the wire the turn stays
// addressable, so nothing that arrives meanwhile can be told the id is unknown —
// and nothing may record it as completed unless the server said so.
describe("RemoteSession completion is a closing state", () => {
  test("a send during a blocked completion posts through the turn's route, never unknown-id", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_hold", responseStreamId: "stream_turn" }))
    const blocked = gate()
    ;(client as unknown as { complete: (id: string, body: Record<string, unknown>) => Promise<void> }).complete =
      async (id, body) => {
        await blocked.promise
        calls.complete.push({ id, body })
      }

    const replying = session.reply("binv_hold", "Done.")
    await tick()
    const sending = session.sendInterim("binv_hold", "One more thought.")
    blocked.open()
    const replied = await replying
    const sent = await sending

    expect(replied).toEqual({ ok: true, message: "sent", closedTurn: true })
    expect(sent.ok).toBe(true)
    expect(sent.message).toContain("follow-up")
    expect(sent.message).not.toContain("No open request")
    expect(calls.invocationMessage).toHaveLength(1)
    expect(calls.complete).toHaveLength(1)
  })

  test("a failed completion re-opens the turn, and the next reply retries it rather than following up", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_reopen" }))
    let failNext = true
    ;(client as unknown as { complete: (id: string, body: Record<string, unknown>) => Promise<void> }).complete =
      async (id, body) => {
        if (failNext) {
          failNext = false
          throw new Error("completion POST failed")
        }
        calls.complete.push({ id, body })
      }

    const failed = await session.reply("binv_reopen", "Done.")
    expect(failed).toMatchObject({ ok: false, retryable: true })
    expect(session.isInflight("binv_reopen")).toBe(true)

    const retried = await session.reply("binv_reopen", "Done.")

    expect(retried).toEqual({ ok: true, message: "sent", closedTurn: true })
    expect(calls.complete).toHaveLength(1)
    expect(calls.invocationMessage).toEqual([])
  })

  test("shutdown settles an in-flight completion instead of racing a /fail past it", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_shutrace" }))
    const blocked = gate()
    ;(client as unknown as { complete: (id: string, body: Record<string, unknown>) => Promise<void> }).complete =
      async (id, body) => {
        await blocked.promise
        calls.complete.push({ id, body })
      }

    const replying = session.reply("binv_shutrace", "Done.")
    await tick()
    const shutting = session.shutdown()
    blocked.open()
    const replied = await replying
    await shutting

    expect(replied).toEqual({ ok: true, message: "sent", closedTurn: true })
    expect(calls.complete).toHaveLength(1)
    expect(calls.fail).toEqual([])
    expect((await session.sendInterim("binv_shutrace", "later")).message).toContain("No open request")
  })
})

describe("RemoteSession completed-route post errors", () => {
  const closed = async (session: RemoteSession, id: string) => {
    seedInflight(session, makeInvocation({ id, responseStreamId: "stream_turn" }))
    await session.reply(id, "Done.")
  }

  test("a deterministic 4xx ends the route, clears its payloads, and is not retryable", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    await closed(session, "binv_term")
    const internals = session as unknown as {
      completed: Map<string, { pending: Map<number, unknown>; invocation: ClaimedInvocation }>
      terminalReplies: Map<string, unknown>
    }
    const route = internals.completed.get("binv_term")!
    const attempts: Array<Record<string, unknown>> = []
    ;(
      client as unknown as { sendInvocationMessage: (i: string, b: Record<string, unknown>) => Promise<void> }
    ).sendInvocationMessage = async (_id, body) => {
      attempts.push(body)
      throw new ThreaApiError("Invocation claim not found", 404, "NOT_FOUND")
    }

    const refused = await session.sendInterim("binv_term", "Late note.")
    const again = await session.sendInterim("binv_term", "Late note.")

    expect(refused).toMatchObject({ ok: false, retryable: false })
    expect(again).toMatchObject({ ok: false, retryable: false })
    expect(attempts).toHaveLength(1)
    expect(internals.completed.has("binv_term")).toBe(false)
    expect(internals.terminalReplies.has("binv_term")).toBe(true)
    expect(route.pending.size).toBe(0)
    expect(route.invocation.claimToken).toBe("")
    expect(calls.invocationMessage).toEqual([])
  })

  test.each([408, 425, 429, 502])("retryable response %i keeps the reserved id", async (status) => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    await closed(session, `binv_retry_${status}`)
    const attempts: Array<Record<string, unknown>> = []
    let failNext = true
    ;(
      client as unknown as { sendInvocationMessage: (i: string, b: Record<string, unknown>) => Promise<void> }
    ).sendInvocationMessage = async (id, body) => {
      attempts.push(body)
      if (failNext) {
        failNext = false
        throw new ThreaApiError("Retry later", status)
      }
      calls.invocationMessage.push({ id, body })
    }

    const invocationId = `binv_retry_${status}`
    const refused = await session.sendInterim(invocationId, "Late note.")
    const retried = await session.sendInterim(invocationId, "Late note.")

    expect(refused).toMatchObject({ ok: false, retryable: true })
    expect(retried.ok).toBe(true)
    expect(attempts.map((body) => body.clientMessageId)).toEqual([
      `remote-send-${invocationId}-1`,
      `remote-send-${invocationId}-1`,
    ])
  })
})

describe("RemoteSession terminal route writes", () => {
  test("should fully settle route state and presence after a terminal open-send error", async () => {
    const { client } = makeFakeClient()
    const { transport, presence } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_open_terminal" }))
    const internals = session as unknown as {
      inflight: Map<
        string,
        {
          state: string
          deadline?: ReturnType<typeof setTimeout>
          closing?: Promise<unknown>
          pending: Map<number, unknown>
          prepared?: unknown
          invocation: ClaimedInvocation
        }
      >
      terminalReplies: Map<string, unknown>
      activeTurnStream?: string
    }
    const route = internals.inflight.get("binv_open_terminal")!
    clearTimeout(route.deadline)
    let timerFired = false
    route.deadline = setTimeout(() => {
      timerFired = true
    }, 5)
    route.closing = Promise.resolve()
    route.prepared = { stale: true }
    internals.activeTurnStream = "stream_root"
    let attempts = 0
    ;(client as unknown as { sendInvocationMessage: () => Promise<void> }).sendInvocationMessage = async () => {
      attempts += 1
      throw new ThreaApiError("Forbidden", 403, "FORBIDDEN")
    }

    const refused = await session.sendInterim("binv_open_terminal", "Progress.")
    const again = await session.sendInterim("binv_open_terminal", "Progress.")
    await new Promise((resolve) => setTimeout(resolve, 15))

    expect(refused).toMatchObject({ ok: false, retryable: false })
    expect(again).toMatchObject({ ok: false, retryable: false })
    expect(attempts).toBe(1)
    expect(internals.inflight.has("binv_open_terminal")).toBe(false)
    expect(internals.terminalReplies.has("binv_open_terminal")).toBe(true)
    expect(route).toMatchObject({
      state: "closed",
      deadline: undefined,
      closing: undefined,
      prepared: undefined,
    })
    expect(route.pending.size).toBe(0)
    expect(route.invocation.claimToken).toBe("")
    expect(internals.activeTurnStream).toBeUndefined()
    expect(timerFired).toBe(false)
    expect(presence.at(-1)?.status).toBe("available")
  })

  test("hands the runtime a mention turn with the stream tree it arrived in", async () => {
    const { client } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const turns: DeliveredTurn[] = []
    const session = makeSession(client, transport, { deliverTurn: async (turn) => void turns.push(turn) })
    await (
      session as unknown as {
        deliverTurn: (invocation: ClaimedInvocation, input: { content: string; attachments: [] }) => Promise<void>
      }
    ).deliverTurn(
      makeInvocation({ id: "binv_mention", rootStreamId: "stream_channel", responseStreamId: "stream_channel_thread" }),
      { content: "Hello", attachments: [] }
    )

    expect(turns).toEqual([
      {
        invocationId: "binv_mention",
        streamId: "stream_channel_thread",
        rootStreamId: "stream_channel",
        sourceMessageId: expect.any(String),
        content: "Hello",
        messageText: "Do the thing",
        attachments: [],
        sealed: false,
      },
    ])
    await session.shutdown()
  })

  test.each([408, 425, 429, 503])("completion status %i retains the prepared final for retry", async (status) => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    const invocationId = `binv_final_retry_${status}`
    seedInflight(session, makeInvocation({ id: invocationId }))
    const attempts: Array<Record<string, unknown>> = []
    let failNext = true
    ;(client as unknown as { complete: (id: string, body: Record<string, unknown>) => Promise<void> }).complete =
      async (id, body) => {
        attempts.push(body)
        if (failNext) {
          failNext = false
          throw new ThreaApiError("Retry later", status)
        }
        calls.complete.push({ id, body })
      }

    expect(await session.reply(invocationId, "Done.")).toMatchObject({ ok: false, retryable: true })
    expect(await session.reply(invocationId, "Done.")).toEqual({
      ok: true,
      message: "sent",
      closedTurn: true,
    })
    expect(attempts).toHaveLength(2)
    expect(attempts[1]).toEqual(attempts[0])
  })
})

describe("RemoteSession permission route posts", () => {
  const PROMPT = { content: "**Claude Code wants to run `Bash`**", clientMessageId: "ccperm-krjtt" }

  test("falls back to the generic stream send when no turn of ours owns the stream", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_elsewhere", responseStreamId: "stream_turn" }))

    await session.postToStream("stream_root", PROMPT)

    expect(calls.invocationMessage).toEqual([])
    expect(calls.sendMessage).toEqual([{ streamId: "stream_root", body: PROMPT }])
  })

  test.each([["Done.\nTHREA_ATTACH: /tmp/report.txt"], ["Done.\n\n![chart](/tmp/chart.png)"]])(
    "refuses a stream post's files before uploading them when the stream is encrypted: %p",
    async (content) => {
      const { client, calls } = makeFakeClient()
      const { transport } = makeFakeTransport()
      const session = makeSession(client, transport)
      const uploads: unknown[] = []
      Object.assign(client, {
        getStream: async () => ({ archivedAt: null, e2eEnabled: true }),
        uploadAttachment: async (form: unknown) => uploads.push(form),
      })

      const posting = session.postToStream("stream_root", { content })

      await expect(posting).rejects.toMatchObject({ status: 400, code: "E2E_STREAM_REQUIRES_CIPHERTEXT" })
      expect({ uploads, sent: calls.sendMessage }).toEqual({ uploads: [], sent: [] })
    }
  )
})

describe("RemoteSession session-archived handling (grace window)", () => {
  function makeGraceSession(params: {
    client: ThreaClient
    transport: BotRuntimeTransport
    archiveGraceMs: number
    onArchived?: (payload: { rootStreamId: string }) => void
  }): RemoteSession {
    return new RemoteSession({
      config: makeConfig(),
      client: params.client,
      delegate: { deliverTurn: async () => {}, ...(params.onArchived ? { onArchived: params.onArchived } : {}) },
      runtime: RUNTIME,
      transport: params.transport,
      archiveGraceMs: params.archiveGraceMs,
    })
  }

  const asInternal = (session: RemoteSession) =>
    session as unknown as {
      handleSessionArchived: (p: unknown) => Promise<void>
      handleSessionRestored: (p: unknown) => Promise<void>
      claimDrain: () => Promise<boolean>
      nextPollDelay: (claimed: boolean) => number
      probeArchiveBackstop: () => Promise<void>
      link: { rootStreamId: string } | undefined
      archive: { detached: boolean }
    }

  test("detaches on archive: goes offline, fails in-flight turns, but does NOT wind down within the grace window", async () => {
    const failed: string[] = []
    const client = {
      fail: async (id: string) => {
        failed.push(id)
      },
    } as unknown as ThreaClient
    const { transport, presence } = makeFakeTransport()
    const archived: Array<{ rootStreamId: string }> = []
    const session = makeGraceSession({
      client,
      transport,
      archiveGraceMs: 60_000,
      onArchived: (payload) => void archived.push(payload),
    })
    seedInflight(session, makeInvocation({ id: "binv_running" }))

    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })

    expect(presence.at(-1)?.status).toBe("offline")
    expect(failed).toEqual(["binv_running"])
    // The wind-down is deferred: an unarchive within the grace window reattaches instead.
    expect(archived).toEqual([])
    expect(asInternal(session).archive.detached).toBe(true)
    // Detached: no claims while the scratchpad is archived, and the poll probes at the reattach cadence.
    expect(await asInternal(session).claimDrain()).toBe(false)
    expect(asInternal(session).nextPollDelay(false)).toBe(15_000)
    await session.shutdown()
  })

  test("a missed restore push still reattaches via the poll probe inside the grace window", async () => {
    const created: unknown[] = []
    const client = {
      fail: async () => {},
      createSession: async (body: unknown) => {
        created.push(body)
        return {
          linkId: "brsl_1",
          rootStreamId: "stream_root",
          activeStreamId: "stream_root",
          runtimeSessionId: "rts-test",
          streamUrlPath: "/w/ws_1/s/stream_root",
        }
      },
      claim: async () => null,
    } as unknown as ThreaClient
    const { transport } = makeFakeTransport()
    const archived: Array<{ rootStreamId: string }> = []
    const session = makeGraceSession({
      client,
      transport,
      archiveGraceMs: 400,
      onArchived: (payload) => void archived.push(payload),
    })

    // No bot:session_restored ever arrives; the probe (grace/4 = 100ms) must
    // find the server-side revived link before the grace (400ms) expires.
    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })
    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(created.length).toBeGreaterThanOrEqual(1)
    // The probe WAITS on the archived scratchpad (grace-window reattach) — it
    // must never ask the server to replace it with a fresh one.
    expect((created[0] as Record<string, unknown>).ifArchived).toBe("wait")
    expect(asInternal(session).archive.detached).toBe(false)
    expect(asInternal(session).link).toMatchObject({ rootStreamId: "stream_root" })
    expect(archived).toEqual([])
    await session.shutdown()
  })

  /** Links the session to `stream_root` the way start() does, so the backstop has something to probe. */
  async function withLink(session: RemoteSession): Promise<void> {
    await (session as unknown as { ensureLink: () => Promise<void> }).ensureLink()
  }

  const linkingClient = (overrides: Record<string, unknown>) =>
    ({
      fail: async () => {},
      claim: async () => null,
      createSession: async () => ({
        linkId: "brsl_1",
        rootStreamId: "stream_root",
        activeStreamId: "stream_root",
        runtimeSessionId: "rts-test",
        streamUrlPath: "/w/ws_1/s/stream_root",
      }),
      ...overrides,
    }) as unknown as ThreaClient

  test("should drop a link when the archive lands while session-create is in flight", async () => {
    const created = gate()
    const client = linkingClient({
      createSession: async () => {
        await created.promise
        return {
          linkId: "brsl_1",
          rootStreamId: "stream_root",
          activeStreamId: "stream_root",
          runtimeSessionId: "rts-test",
          streamUrlPath: "/w/ws_1/s/stream_root",
        }
      },
    })
    const linked: unknown[] = []
    const { transport } = makeFakeTransport()
    const session = new RemoteSession({
      config: makeConfig(),
      client,
      delegate: { deliverTurn: async () => {}, onLinked: (link) => void linked.push(link) },
      runtime: RUNTIME,
      transport,
      archiveGraceMs: 60_000,
    })

    const linking = withLink(session)
    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })
    created.open()
    await linking

    expect({ link: asInternal(session).link, linked }).toEqual({ link: undefined, linked: [] })
    await session.shutdown()
  })

  test("should drop a link when the archive lands while onLinked is running", async () => {
    const callback = gate()
    const { transport } = makeFakeTransport()
    const session = new RemoteSession({
      config: makeConfig(),
      client: linkingClient({}),
      delegate: { deliverTurn: async () => {}, onLinked: () => callback.promise },
      runtime: RUNTIME,
      transport,
      archiveGraceMs: 60_000,
    })

    const linking = withLink(session)
    await flush()
    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })
    callback.open()
    await linking

    expect(asInternal(session).link).toBeUndefined()
    await session.shutdown()
  })

  test("should stay attached when an archive push names a retired root", async () => {
    const { transport } = makeFakeTransport()
    const session = makeGraceSession({ client: linkingClient({}), transport, archiveGraceMs: 60_000 })
    await withLink(session)

    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_retired" })

    expect(asInternal(session).archive.detached).toBe(false)
    await session.shutdown()
  })

  test("an archive with no push is caught by the backstop probe and winds down through the same grace window", async () => {
    let links = 0
    const client = linkingClient({
      getStreamArchivedAt: async () => "2026-07-20T10:00:00.000Z",
      // The initial link, then the reattach probes the detach schedules — which
      // keep failing because the scratchpad is still archived.
      createSession: async () => {
        if (links++ > 0) throw new ThreaApiError("scratchpad is archived", 409, "SCRATCHPAD_ARCHIVED")
        return {
          linkId: "brsl_1",
          rootStreamId: "stream_root",
          activeStreamId: "stream_root",
          runtimeSessionId: "rts-test",
          streamUrlPath: "/w/ws_1/s/stream_root",
        }
      },
    })
    const { transport, presence } = makeFakeTransport()
    const archived: Array<{ rootStreamId: string }> = []
    const session = makeGraceSession({
      client,
      transport,
      archiveGraceMs: 300,
      onArchived: (payload) => void archived.push(payload),
    })
    await withLink(session)

    // bot:session_archived never arrived — only the probe knows.
    await asInternal(session).probeArchiveBackstop()

    expect(asInternal(session).archive.detached).toBe(true)
    expect(presence.at(-1)?.status).toBe("offline")
    // Still archived when the grace expires (the reattach probe re-links, but
    // handleSessionRestored never fires), so the connector wind-down runs.
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(archived).toEqual([{ rootStreamId: "stream_root" }])
    await session.shutdown()
  })

  test("a cold-start link asks the server to replace an archived scratchpad (ifArchived=replace)", async () => {
    const created: unknown[] = []
    const client = {
      createSession: async (body: unknown) => {
        created.push(body)
        return {
          linkId: "brsl_1",
          rootStreamId: "stream_root",
          activeStreamId: "stream_root",
          runtimeSessionId: "rts-test",
          streamUrlPath: "/w/ws_1/s/stream_root",
        }
      },
    } as unknown as ThreaClient
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)

    await (session as unknown as { ensureLink: () => Promise<void> }).ensureLink()

    // No archivePending at cold start: a deterministic identity pointing at a
    // scratchpad the user archived must mint a fresh one, not wedge on 409s.
    expect(created).toHaveLength(1)
    expect((created[0] as Record<string, unknown>).ifArchived).toBe("replace")
    await session.shutdown()
  })

  test("bot:session_restored within the grace cancels the wind-down and reattaches the same scratchpad", async () => {
    const created: unknown[] = []
    const client = {
      fail: async () => {},
      getMe: async () => ({ kind: "bot" }),
      createSession: async (body: unknown) => {
        created.push(body)
        return {
          linkId: "brsl_1",
          rootStreamId: "stream_root",
          activeStreamId: "stream_root",
          runtimeSessionId: "rts-test",
          streamUrlPath: "/w/ws_1/s/stream_root",
        }
      },
      claim: async () => null,
    } as unknown as ThreaClient
    const { transport, presence } = makeFakeTransport()
    const archived: Array<{ rootStreamId: string }> = []
    const session = makeGraceSession({
      client,
      transport,
      archiveGraceMs: 60_000,
      onArchived: (payload) => void archived.push(payload),
    })

    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })
    await asInternal(session).handleSessionRestored({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })

    // Reattached: session-create re-issued (the server revives the same link),
    // presence back to available, wind-down cancelled, claims live again.
    expect(created).toHaveLength(1)
    expect(asInternal(session).archive.detached).toBe(false)
    expect(asInternal(session).link).toMatchObject({ rootStreamId: "stream_root" })
    expect(session.statusSnapshot.linkGeneration).toBe(2)
    expect(presence.map((entry) => entry.status)).toEqual(["offline", "available"])
    expect(archived).toEqual([])
    await session.shutdown()
  })

  test("winds down (onArchived) when the grace expires without a restore", async () => {
    const client = { fail: async () => {} } as unknown as ThreaClient
    const { transport, presence } = makeFakeTransport()
    const archived: Array<{ rootStreamId: string }> = []
    const session = makeGraceSession({
      client,
      transport,
      archiveGraceMs: 10,
      onArchived: (payload) => void archived.push(payload),
    })

    await asInternal(session).handleSessionArchived({ runtimeSessionId: "rts-test", rootStreamId: "stream_root" })
    await new Promise((resolve) => setTimeout(resolve, 60))

    expect(archived).toEqual([{ rootStreamId: "stream_root" }])
    expect(presence.at(-1)?.status).toBe("offline")
  })
})

describe("RemoteSession.shutdown", () => {
  test("marks presence offline and fails every in-flight claim", async () => {
    const failed: Array<{ id: string; body: Record<string, unknown> }> = []
    const client = {
      fail: async (id: string, body: Record<string, unknown>) => {
        failed.push({ id, body })
      },
    } as unknown as ThreaClient
    const { transport, presence } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_a", claimToken: "tok_a" }))
    seedInflight(session, makeInvocation({ id: "binv_b", claimToken: "tok_b" }))
    ;(session as any).inflight
      .get("binv_a")
      .contributors.push(makeInvocation({ id: "binv_a_dependency", claimToken: "tok_a_dependency" }))

    await session.shutdown()

    expect(presence.at(-1)?.status).toBe("offline")
    expect(failed.map((entry) => entry.id).sort()).toEqual(["binv_a", "binv_a_dependency", "binv_b"])
    expect(failed.find((entry) => entry.id === "binv_a")?.body).toMatchObject({
      claimToken: "tok_a",
      errorMessage: "Test runtime shut down",
    })
    expect((session as unknown as { inflight: Map<string, unknown> }).inflight.size).toBe(0)
  })

  test("should leave in-flight claims to lapse when the host is gone", async () => {
    const failed: string[] = []
    const client = {
      fail: async (id: string) => {
        failed.push(id)
      },
    } as unknown as ThreaClient
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_a" }))

    await session.shutdown({ hostGone: true })

    expect(failed).toEqual([])
  })
})

describe("session control via the actuator", () => {
  test("routes an advertised command to runCommand and closes it with the summary on its own entry", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const ran: Array<{ name: string; args: string; context: SessionControlInvocationContext }> = []
    const session = makeSession(client, transport, {
      sessionControl: {
        commands: ["stop", "model"],
        interrupt: () => true,
        runCommand: async (name, args, context) => {
          ran.push({ name, args, context })
          return { ok: true, summary: "Set model to `opus`." }
        },
      },
    })
    const invocation = makeInvocation({
      id: "binv_cmd",
      trigger: "session-control",
      responseStreamId: "stream_thread",
      promptMarkdown: "/model opus",
      metadata: { command: { executionKind: "bot-runtime", id: "cmd_1", name: "model", args: "opus" } },
    })

    await (
      session as unknown as { handleSessionControl: (inv: ClaimedInvocation) => Promise<void> }
    ).handleSessionControl(invocation)

    expect(ran).toEqual([
      {
        name: "model",
        args: "opus",
        context: {
          rootStreamId: "stream_root",
          streamId: "stream_thread",
          sourceMessageId: invocation.sourceMessageId,
        },
      },
    ])
    expect(calls.complete[0]?.body).toEqual({
      instanceId: "rt-test",
      claimToken: invocation.claimToken,
      sourceRevision: invocation.sourceRevision,
      summary: "Set model to `opus`.",
      metadata: {
        "remote.invocationId": "binv_cmd",
        "remote.sessionControl": "true",
      },
    })
  })

  test("fails a rejected command with its reason and posts nothing", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport, {
      sessionControl: {
        commands: ["stop", "spawn"],
        interrupt: () => true,
        runCommand: async () => ({ ok: false, message: "Usage: `/spawn <name>`." }),
      },
    })
    const invocation = makeInvocation({
      id: "binv_spawn_rejected",
      trigger: "session-control",
      promptMarkdown: "/spawn",
      metadata: { command: { executionKind: "bot-runtime", id: "cmd_3", name: "spawn", args: "" } },
    })

    await (
      session as unknown as { handleSessionControl: (inv: ClaimedInvocation) => Promise<void> }
    ).handleSessionControl(invocation)

    expect({
      completes: calls.complete,
      fails: calls.fail.map(({ id, body }) => ({ id, error: body.errorMessage })),
    }).toEqual({
      completes: [],
      fails: [{ id: "binv_spawn_rejected", error: "Usage: `/spawn <name>`." }],
    })
  })

  test("runs a post-ack action only after acknowledgement completes", async () => {
    const { client } = makeFakeClient()
    const { transport, presence } = makeFakeTransport()
    const order: string[] = []
    const complete = (client as unknown as { complete: (...args: unknown[]) => Promise<void> }).complete
    ;(client as unknown as { complete: (...args: unknown[]) => Promise<void> }).complete = async (...args) => {
      await complete(...args)
      order.push("ack")
    }
    const session = makeSession(client, transport, {
      sessionControl: {
        commands: ["reconnect"],
        interrupt: () => true,
        runCommand: async () => ({ ok: true, message: "accepted", afterAck: () => order.push("start") }),
      },
    })
    ;(session as any).link = { rootStreamId: "stream_root" }

    await (
      session as unknown as { handleSessionControl: (inv: ClaimedInvocation) => Promise<void> }
    ).handleSessionControl(
      makeInvocation({
        trigger: "session-control",
        metadata: { command: { executionKind: "bot-runtime", id: "cmd", name: "reconnect", args: "" } },
      })
    )
    expect(order).toEqual(["ack", "start"])
    expect(presence.at(-1)).toMatchObject({ status: "busy", acceptingInvocations: false })
  })

  test("hands a command off with its claim: no ack, no fail, the observation released, intake held", async () => {
    const command = makeInvocation({
      id: "binv_handoff",
      trigger: "session-control",
      requiredCapability: "session-control",
      claimToken: "tok_handoff",
      metadata: { command: { executionKind: "bot-runtime", id: "cmd_done", name: "done", args: "" } },
    })
    const claims: unknown[] = []
    const { session, fake, calls } = makeObservedControlSession([command], {
      sessionControl: {
        commands: ["done"],
        interrupt: () => true,
        runCommand: async () => ({ ok: true, handoff: (claim) => void claims.push(claim) }),
      },
    })
    ;(session as any).link = { rootStreamId: "stream_root" }

    await (session as any).claimDrain()

    expect({
      claims,
      complete: calls.complete,
      fail: calls.fail,
      released: fake.observations.get("binv_handoff")?.unregistered,
      presence: fake.presence.at(-1),
    }).toEqual({
      claims: [{ workspaceId: "ws_1", invocationId: "binv_handoff", instanceId: "rt-test", claimToken: "tok_handoff" }],
      complete: [],
      fail: [],
      released: true,
      presence: expect.objectContaining({ status: "busy", acceptingInvocations: false }),
    })
    await session.shutdown()
  })

  test("a failed actuator command fails the invocation instead of completing it", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport, {
      sessionControl: {
        commands: ["kick"],
        interrupt: () => true,
        runCommand: async () => {
          throw new Error("harnessd could not find the runtime")
        },
      },
    })
    const invocation = makeInvocation({
      id: "binv_kick",
      trigger: "session-control",
      promptMarkdown: "/kick",
      metadata: { command: { executionKind: "bot-runtime", id: "cmd_kick", name: "kick", args: "" } },
    })

    await (
      session as unknown as { handleSessionControl: (inv: ClaimedInvocation) => Promise<void> }
    ).handleSessionControl(invocation)

    expect(calls.complete).toEqual([])
    expect(calls.fail).toEqual([
      {
        id: "binv_kick",
        body: {
          instanceId: "rt-test",
          claimToken: "tok",
          errorMessage: "harnessd could not find the runtime",
        },
      },
    ])
  })
})

const claimDrain = (session: RemoteSession) =>
  (session as unknown as { claimDrain: () => Promise<boolean> }).claimDrain()
const plainMessage = (id: string, streamId: string, promptMarkdown = id) =>
  makeInvocation({ id, responseStreamId: streamId, sourceMessageId: `src_${id}`, promptMarkdown })
const enqueuedMessage = (id: string, streamId: string) =>
  makeInvocation({
    id,
    responseStreamId: streamId,
    sourceMessageId: `src_${id}`,
    promptMarkdown: id,
    requiredCapability: "queued-message",
  })
const controlCommand = (id: string, streamId: string, name: string, args = "") =>
  makeInvocation({
    id,
    responseStreamId: streamId,
    sourceMessageId: `src_${id}`,
    trigger: "session-control",
    requiredCapability: "session-control",
    promptMarkdown: `/${name} ${args}`.trim(),
    metadata: { command: { executionKind: "bot-runtime", id: `cmd_${id}`, name, args } },
  })
const reactionMessage = (id: string, streamId: string, metadata: Record<string, unknown> | null = reactionMetadata) =>
  makeInvocation({
    id,
    responseStreamId: streamId,
    sourceMessageId: `msg_${id}`,
    trigger: "reaction",
    requiredCapability: "reaction",
    promptMarkdown: "All checks green.",
    metadata: metadata ?? {},
  })
const reactionMetadata = {
  reaction: { events: [{ action: "added", emoji: ":white_check_mark:", reactorId: "usr_1", reactorName: "Kris" }] },
}
const renderedReaction = (id: string) =>
  [
    `Kris reacted :white_check_mark: to your message msg_${id}.`,
    "",
    "Your message:",
    "> All checks green.",
    "",
    "This is a reaction, not a message. Reply only if it calls for one. To stay silent, reply exactly THREA_NO_RESPONSE.",
  ].join("\n")
const steerOk = () => true

/**
 * A session over a fake server queue that honours capabilities, stream scope
 * and exclusion (session control bypasses exclusion, as on the server).
 */
function makeQueuedSession(
  queue: ClaimedInvocation[],
  options: {
    maxConcurrentTurns?: number
    serverIgnoresExclusion?: boolean
    reactions?: boolean
    steer?: SessionControlActuator["steer"]
  } = {}
) {
  const delivered: string[] = []
  const contents: string[] = []
  const claims: Array<Record<string, unknown>> = []
  const interrupts: Array<string | undefined> = []
  const steers: Array<{ text: string; streamId: string; edit?: boolean; answer?: string }> = []
  const steeredAttachments: DownloadedAttachment[][] = []
  const held = { value: false }
  const { client, calls } = makeFakeClient()
  Object.assign(client as unknown as Record<string, unknown>, {
    claim: async (body: Record<string, unknown>) => {
      claims.push(body)
      const scope = body.responseStreamId
      const caps = (body.supportedCapabilities ?? []) as string[]
      const exclude = options.serverIgnoresExclusion ? [] : ((body.excludeResponseStreamIds ?? []) as string[])
      const index = queue.findIndex(
        (item) =>
          caps.includes(item.requiredCapability) &&
          (!scope || item.responseStreamId === scope) &&
          (item.trigger === "session-control" || !exclude.includes(item.responseStreamId))
      )
      return index === -1 ? null : queue.splice(index, 1)[0]
    },
  })
  const fake = makeFakeTransport()
  const steer = options.steer
  const session = new RemoteSession({
    config: makeConfig(),
    client,
    delegate: {
      deliverTurn: async (turn) => {
        delivered.push(turn.invocationId)
        contents.push(turn.content)
      },
      reactions: options.reactions,
      sessionControl: {
        commands: ["stop"],
        interrupt: (streamId) => {
          interrupts.push(streamId)
          return true
        },
        ...(steer
          ? {
              steer: (
                text: string,
                streamId: string,
                attachments: DownloadedAttachment[],
                steerOptions?: { edit?: boolean; answer?: string }
              ) => {
                steers.push({ text, streamId, ...steerOptions })
                steeredAttachments.push(attachments)
                return steer(text, streamId, attachments)
              },
            }
          : {}),
        isHeld: () => held.value,
        runCommand: async () => ({ ok: true, message: "ok" }),
      },
    },
    runtime: { ...RUNTIME, maxConcurrentTurns: options.maxConcurrentTurns ?? 1 },
    transport: fake.transport,
  })
  const drainClaims = () =>
    claims
      .filter((body) => body.responseStreamId === undefined)
      .map((body) => ({ caps: body.supportedCapabilities, exclude: body.excludeResponseStreamIds }))
  return {
    session,
    client,
    queue,
    delivered,
    contents,
    claims,
    drainClaims,
    interrupts,
    steers,
    steeredAttachments,
    calls,
    fake,
    held,
  }
}

describe("messages to a running turn (steer by default, /enqueue waits)", () => {
  const steerSteps = (h: ReturnType<typeof makeQueuedSession>) =>
    h.fake.steps.filter((step) => step.frames[0]?.stepType === "steer")

  for (const maxConcurrentTurns of [1, 2]) {
    test(`injects a plain message into the running turn, bound to it, and closes with it (capacity ${maxConcurrentTurns})`, async () => {
      const h = makeQueuedSession([plainMessage("binv_a", "stream_a")], { steer: steerOk, maxConcurrentTurns })
      await claimDrain(h.session)
      h.queue.push(plainMessage("binv_b", "stream_a", "also do b"))

      await claimDrain(h.session)
      const closedBefore = h.calls.complete.map((call) => call.id)
      await h.session.reply("binv_a", "done")
      await waitUntil(() => h.calls.complete.some((call) => call.id === "binv_b"))

      expect({
        delivered: h.delivered,
        steers: h.steers,
        steps: steerSteps(h),
        scopedClaim: h.claims.findLast((body) => body.responseStreamId === "stream_a"),
        closedBefore,
        owner: h.calls.complete.find((call) => call.id === "binv_a")?.body.finalMessageMarkdown,
        contributor: h.calls.complete.find((call) => call.id === "binv_b")?.body.noResponse,
      }).toMatchObject({
        delivered: ["binv_a"],
        steers: [{ text: "also do b", streamId: "stream_a" }],
        steps: [{ invocationId: "binv_a", frames: [{ stepType: "steer", content: "also do b" }] }],
        scopedClaim: { supportedCapabilities: ["active-scratchpad", "mentionable"], responseStreamId: "stream_a" },
        closedBefore: [],
        owner: "done",
        contributor: true,
      })
    })
  }

  test("an idle claim delivers a reaction as the rendered prompt", async () => {
    const h = makeQueuedSession([reactionMessage("binv_r", "stream_a")], { steer: steerOk, reactions: true })

    await claimDrain(h.session)

    expect({ delivered: h.delivered, contents: h.contents }).toEqual({
      delivered: ["binv_r"],
      contents: [renderedReaction("binv_r")],
    })
  })

  test("queued-message is not claimed while a turn runs and is claimed once idle", async () => {
    const h = makeQueuedSession([plainMessage("binv_a", "stream_a")], { steer: steerOk })
    await claimDrain(h.session)
    h.queue.push(enqueuedMessage("binv_q", "stream_a"))

    await claimDrain(h.session)
    const whileBusy = { delivered: [...h.delivered], steers: [...h.steers], left: h.queue.map((item) => item.id) }
    await h.session.reply("binv_a", "done")
    await waitUntil(() => h.delivered.length === 2)

    expect({ whileBusy, delivered: h.delivered }).toEqual({
      whileBusy: { delivered: ["binv_a"], steers: [], left: ["binv_q"] },
      delivered: ["binv_a", "binv_q"],
    })
  })

  test("a thrown steer fails the message visibly and leaves the turn running", async () => {
    const h = makeQueuedSession([plainMessage("binv_a", "stream_a")], {
      steer: () => {
        throw new Error("pane gone")
      },
    })
    await claimDrain(h.session)
    h.queue.push(plainMessage("binv_b", "stream_a"))

    await claimDrain(h.session)

    expect({
      fail: h.calls.fail.map((call) => ({ id: call.id, error: call.body.errorMessage })),
      steps: steerSteps(h),
      inflight: h.session.isInflight("binv_a"),
    }).toEqual({
      fail: [{ id: "binv_b", error: "Steer failed: pane gone" }],
      steps: [],
      inflight: true,
    })
  })

  for (const maxConcurrentTurns of [1, 2]) {
    test(`a refused steer waits and becomes the next turn only once the owner has fully closed (capacity ${maxConcurrentTurns})`, async () => {
      const h = makeQueuedSession([plainMessage("binv_a", "stream_a")], { steer: () => false, maxConcurrentTurns })
      await claimDrain(h.session)
      h.queue.push(plainMessage("binv_b", "stream_a", "also do b"))
      let releaseComplete!: () => void
      const completeGate = new Promise<void>((resolve) => {
        releaseComplete = resolve
      })
      const complete = (h.client as unknown as { complete: (...args: unknown[]) => Promise<void> }).complete
      Object.assign(h.client as unknown as Record<string, unknown>, {
        complete: async (...args: unknown[]) => {
          await completeGate
          await complete(...args)
        },
      })

      await claimDrain(h.session)
      const afterRefusal = { delivered: [...h.delivered], steps: steerSteps(h), fail: [...h.calls.fail] }
      const reply = h.session.reply("binv_a", "done")
      await claimDrain(h.session)
      const whileClosing = [...h.delivered]
      releaseComplete()
      await reply
      await waitUntil(() => h.delivered.length === 2)

      expect({
        afterRefusal,
        whileClosing,
        delivered: h.delivered,
        content: h.contents[1],
        inflight: h.session.isInflight("binv_b"),
        fail: h.calls.fail,
      }).toEqual({
        afterRefusal: { delivered: ["binv_a"], steps: [], fail: [] },
        whileClosing: ["binv_a"],
        delivered: ["binv_a", "binv_b"],
        content: "also do b",
        inflight: true,
        fail: [],
      })
    })
  }

  test("a waiting message runs its edited text, folded with what was sent after it", async () => {
    const h = makeQueuedSession([plainMessage("binv_a", "stream_a")], { steer: () => false })
    await claimDrain(h.session)
    h.queue.push(plainMessage("binv_b", "stream_a"))
    await claimDrain(h.session)
    h.queue.push(plainMessage("binv_c", "stream_a"))
    await claimDrain(h.session)

    const edit = await h.fake.observations.get("binv_b")!.update(plaintextUpdate({ promptMarkdown: "b edited" }))
    await h.session.reply("binv_a", "done")
    await waitUntil(() => h.delivered.length === 2)

    expect({
      edit,
      steers: h.steers.map((steer) => steer.text),
      delivered: h.delivered,
      content: h.contents[1],
    }).toEqual({
      edit: "applied",
      steers: ["binv_b"],
      delivered: ["binv_a", "binv_b"],
      content: buildSteerContent(["b edited", "binv_c"]),
    })
  })

  test("editing a steered message steers the correction into the owner, which keeps running", async () => {
    const h = makeQueuedSession([plainMessage("binv_a", "stream_a")], { steer: steerOk })
    await claimDrain(h.session)
    h.queue.push({
      ...plainMessage("binv_b", "stream_a", "do b"),
      context: {
        kind: "inline",
        messages: [
          {
            messageId: "msg_old",
            role: "user",
            authorId: "user_1",
            authorType: "user",
            contentMarkdown: "earlier context",
            createdAt: "",
          },
        ],
      },
    })
    await claimDrain(h.session)
    Object.assign(h.client as unknown as Record<string, unknown>, { listStreamMessages: async () => [] })

    const outcome = await h.fake.observations.get("binv_b")!.update(plaintextUpdate({ promptMarkdown: "do b2" }))
    const ownerRunning = h.session.isInflight("binv_a")
    await h.session.reply("binv_a", "done")

    expect({
      outcome,
      ownerRunning,
      steers: h.steers.map((steer) => steer.text),
      steps: steerSteps(h).map((step) => ({ invocationId: step.invocationId, content: step.frames[0]?.content })),
      interrupts: h.interrupts,
      completed: h.calls.complete.map((call) => call.id),
      fail: h.calls.fail,
    }).toEqual({
      outcome: "applied",
      ownerRunning: true,
      steers: ["do b", "do b2"],
      steps: [
        { invocationId: "binv_a", content: "do b" },
        { invocationId: "binv_a", content: "do b2" },
      ],
      interrupts: [],
      completed: ["binv_a", "binv_b"],
      fail: [],
    })
  })
})

describe("claim wakeups and retries", () => {
  test("should claim a queued message when the running turn finishes", async () => {
    jest.useFakeTimers()
    const { client } = makeFakeClient()
    const { transport } = makeFakeTransport()
    Object.assign(transport, { socketConnected: true })
    const pending = [makeInvocation({ id: "binv_pending" })]
    const delivered: string[] = []
    spyOn(client, "claim").mockImplementation(async (body) =>
      (body.supportedCapabilities as string[]).includes("active-scratchpad") ? (pending.shift() ?? null) : null
    )
    const session = makeSession(client, transport, {
      deliverTurn: async (turn) => {
        delivered.push(turn.invocationId)
      },
      sessionControl: {
        commands: ["status"],
        interrupt: () => true,
        runCommand: async () => ({ ok: true, message: "status" }),
      },
    })
    seedInflight(session, makeInvocation({ id: "binv_running" }))
    try {
      await (session as unknown as { claimDrain(): Promise<boolean> }).claimDrain()
      expect(delivered).toEqual([])
      expect(await session.reply("binv_running", "done")).toMatchObject({ ok: true })
      jest.advanceTimersByTime(0)
      await flush()
      expect(delivered).toEqual(["binv_pending"])
    } finally {
      await session.shutdown()
      jest.useRealTimers()
    }
  })

  test("should not schedule transient retries for an invalid API key", async () => {
    jest.useFakeTimers()
    const { client } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const claim = spyOn(client, "claim")
    claim.mockRejectedValue(new ThreaApiError("unauthorized", 401))
    const session = makeSession(client, transport)
    try {
      await (session as unknown as { claimDrain(): Promise<boolean> }).claimDrain()
      jest.advanceTimersByTime(120_000)
      await flush()
      expect(claim).toHaveBeenCalledTimes(1)
    } finally {
      await session.shutdown()
      jest.useRealTimers()
    }
  })

  test("should back off repeated claim failures and cancel retries on shutdown", async () => {
    jest.useFakeTimers()
    const { client } = makeFakeClient()
    const { transport } = makeFakeTransport()
    Object.assign(transport, { socketConnected: true })
    const claim = spyOn(client, "claim")
    claim.mockRejectedValue(new ThreaApiError("unavailable", 503))
    const session = makeSession(client, transport)
    const drain = () => (session as unknown as { claimDrain(): Promise<boolean> }).claimDrain()
    try {
      await drain()
      for (const delay of [3_000, 6_000, 12_000, 24_000, 48_000, 96_000, 120_000, 120_000]) {
        const before = claim.mock.calls.length
        jest.advanceTimersByTime(delay - 1)
        await flush()
        expect(claim).toHaveBeenCalledTimes(before)
        jest.advanceTimersByTime(1)
        jest.advanceTimersByTime(0)
        await flush()
        expect(claim).toHaveBeenCalledTimes(before + 1)
      }
      await session.shutdown()
      const before = claim.mock.calls.length
      jest.advanceTimersByTime(120_000)
      await flush()
      expect(claim).toHaveBeenCalledTimes(before)
    } finally {
      await session.shutdown()
      jest.useRealTimers()
    }
  })
})

describe("no-socket poll backoff", () => {
  test("doubles empty socketless ticks to the cap; claim, socket, or reconnect resets", () => {
    const { client } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport) as unknown as {
      nextPollDelay: (claimed: boolean) => number
    }

    expect(session.nextPollDelay(false)).toBe(3000)
    expect(session.nextPollDelay(false)).toBe(6000)
    expect(session.nextPollDelay(false)).toBe(12000)
    for (let i = 0; i < 10; i++) session.nextPollDelay(false)
    expect(session.nextPollDelay(false)).toBe(120_000)

    // Claimed work while socketless → back to the fast cadence.
    expect(session.nextPollDelay(true)).toBe(3000)
    expect(session.nextPollDelay(false)).toBe(3000)

    // Socket up → slow backstop, and the backoff restarts fresh on the next outage.
    for (let i = 0; i < 5; i++) session.nextPollDelay(false)
    ;(transport as unknown as { socketConnected: boolean }).socketConnected = true
    expect(session.nextPollDelay(false)).toBe(15 * 60 * 1000)
    ;(transport as unknown as { socketConnected: boolean }).socketConnected = false
    expect(session.nextPollDelay(false)).toBe(3000)
  })
})

describe("folding queued messages into one turn", () => {
  const asInternal = (session: RemoteSession) => session as unknown as { claimDrain: () => Promise<boolean> }

  function makeFoldSession(queue: ClaimedInvocation[], overrides: { deliverTurn?: () => Promise<void> } = {}) {
    const delivered: DeliveredTurn[] = []
    const completed: Array<{ id: string; body: Record<string, unknown> }> = []
    const failed: Array<{ id: string; body: Record<string, unknown> }> = []
    const claims: Array<Record<string, unknown>> = []
    const interrupts: number[] = []
    const client = {
      claim: async (body: Record<string, unknown>) => {
        claims.push(body)
        const scope = body.responseStreamId
        const caps = (body.supportedCapabilities ?? []) as string[]
        // The server-side predicates, modelled: a claim only returns work whose
        // required capability was offered, and a scoped claim only returns an
        // invocation answering into that stream.
        const index = queue.findIndex(
          (item) => caps.includes(item.requiredCapability) && (!scope || item.responseStreamId === scope)
        )
        return index === -1 ? null : queue.splice(index, 1)[0]
      },
      complete: async (id: string, body: Record<string, unknown>) => {
        completed.push({ id, body })
      },
      fail: async (id: string, body: Record<string, unknown>) => {
        failed.push({ id, body })
      },
      sendMessage: async () => {},
    } as unknown as ThreaClient
    const fake = makeFakeTransport()
    const session = makeSession(client, fake.transport, {
      deliverTurn:
        overrides.deliverTurn ??
        (async (turn: DeliveredTurn) => {
          delivered.push(turn)
        }),
      sessionControl: {
        commands: ["stop"],
        interrupt: () => {
          interrupts.push(Date.now())
          return true
        },
        runCommand: async () => ({ ok: true, message: "ok" }),
      },
    })
    return { session, client, delivered, completed, failed, claims, interrupts, observations: fake.observations }
  }

  test("N messages queued behind one become a single turn that sees all of them", async () => {
    // The lag this fixes: each queued message used to become its own turn, so
    // the reply to the first arrived after the user had sent three more.
    const { session, delivered, completed, observations } = makeFoldSession([
      makeInvocation({ id: "binv_1", promptMarkdown: "first" }),
      makeInvocation({ id: "binv_2", promptMarkdown: "second" }),
      makeInvocation({ id: "binv_3", promptMarkdown: "third" }),
    ])

    await asInternal(session).claimDrain()

    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.invocationId).toBe("binv_1")
    expect(delivered[0]?.content).toContain("Handle all of the following together (most recent last)")
    for (const text of ["first", "second", "third"]) expect(delivered[0]?.content).toContain(text)
    expect(completed).toEqual([])
    expect([observations.get("binv_2")?.unregistered, observations.get("binv_3")?.unregistered]).toEqual([false, false])
    expect(await session.reply("binv_1", "done")).toEqual({ ok: true, message: "sent", closedTurn: true })
    expect(completed.map((item) => item.id)).toEqual(["binv_1", "binv_2", "binv_3"])
    expect([observations.get("binv_2")?.unregistered, observations.get("binv_3")?.unregistered]).toEqual([true, true])
    await session.shutdown()
  })

  test("a lone message is delivered verbatim, with no fold wrapper", async () => {
    const { session, delivered, completed } = makeFoldSession([
      makeInvocation({ id: "binv_1", promptMarkdown: "just the one" }),
    ])

    await asInternal(session).claimDrain()

    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.content).not.toContain("Handle all of the following together")
    expect(delivered[0]?.content).toContain("just the one")
    expect(completed).toEqual([])
    await session.shutdown()
  })

  test("a queued /stop is never folded as text — it stops the turn the fold started", async () => {
    const stop = makeInvocation({
      id: "binv_stop",
      promptMarkdown: "/stop",
      trigger: "session-control",
      requiredCapability: "session-control",
      metadata: { command: { executionKind: "bot-runtime", id: "cmd_1", name: "stop", args: "" } },
    })
    const { session, delivered, completed, interrupts } = makeFoldSession([
      makeInvocation({ id: "binv_1", promptMarkdown: "first" }),
      makeInvocation({ id: "binv_2", promptMarkdown: "second" }),
      stop,
    ])

    await asInternal(session).claimDrain()

    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.content).toContain("first")
    expect(delivered[0]?.content).toContain("second")
    expect(delivered[0]?.content).not.toContain("/stop")
    // The point of not folding it: it has to actually stop the turn the fold
    // just started. Asserting only on the prompt text proved nothing.
    expect(interrupts).toHaveLength(1)
    expect(completed.map((item) => item.id).sort()).toEqual(["binv_1", "binv_2", "binv_stop"])
    await session.shutdown()
  })

  test("should leave another stream's message out of the fold when it is queued behind the primary", async () => {
    const queue = [
      makeInvocation({ id: "binv_1", promptMarkdown: "first" }),
      makeInvocation({ id: "binv_other", promptMarkdown: "elsewhere", responseStreamId: "stream_other" }),
    ]
    const { session, delivered } = makeFoldSession(queue)

    await asInternal(session).claimDrain()

    expect({
      turns: delivered.map((turn) => turn.invocationId),
      folded: delivered[0]?.content.includes("elsewhere"),
      stillQueued: queue.map((item) => item.id),
    }).toEqual({ turns: ["binv_1"], folded: false, stillQueued: ["binv_other"] })
    await session.shutdown()
  })

  test("should fail the folded messages and still run a swept /stop when delivery throws", async () => {
    const stop = makeInvocation({
      id: "binv_stop",
      promptMarkdown: "/stop",
      trigger: "session-control",
      requiredCapability: "session-control",
      metadata: { command: { executionKind: "bot-runtime", id: "cmd_1", name: "stop", args: "" } },
    })
    const { session, failed, completed } = makeFoldSession(
      [makeInvocation({ id: "binv_1", promptMarkdown: "first" }), makeInvocation({ id: "binv_2" }), stop],
      {
        deliverTurn: async () => {
          throw new Error("runtime unavailable")
        },
      }
    )

    await asInternal(session).claimDrain()

    expect({
      failed: failed.map((item) => item.id).sort(),
      busy: session.isInflight("binv_1"),
      completed: completed.map((item) => item.id),
    }).toEqual({ failed: ["binv_1", "binv_2"], busy: false, completed: ["binv_stop"] })
    await session.shutdown()
  })
})

function plaintextUpdate(overrides: Partial<InvocationInputUpdate> = {}): InvocationInputUpdate {
  return { sourceRevision: 2, delivery: "plaintext", promptMarkdown: "updated", attachmentRefs: [], ...overrides }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("condition timed out")
    await Bun.sleep(1)
  }
}

function makeObservedControlSession(
  queue: ClaimedInvocation[],
  delegate: Partial<RemoteSessionDelegate> = {},
  runtime: RuntimeDescriptor = RUNTIME,
  onSync?: (params: ObserveClaimParams) => void | Promise<void>
) {
  const { client, calls } = makeFakeClient()
  ;(client as unknown as { claim: (body: Record<string, unknown>) => Promise<ClaimedInvocation | null> }).claim =
    async (body) => {
      const scope = body.responseStreamId
      const caps = (body.supportedCapabilities ?? []) as string[]
      const index = queue.findIndex(
        (item) => caps.includes(item.requiredCapability) && (!scope || item.responseStreamId === scope)
      )
      return index === -1 ? null : queue.splice(index, 1)[0]!
    }
  ;(client as unknown as { listStreamMessages: () => Promise<unknown[]> }).listStreamMessages = async () => []
  const fake = makeFakeTransport(onSync)
  const delivered: Array<{ invocationId: string; content: string }> = []
  const steered: string[] = []
  const interrupts: string[] = []
  const actuator: SessionControlActuator = {
    commands: ["stop"],
    interrupt: () => {
      interrupts.push("interrupt")
      return true
    },
    steer: async (text) => {
      steered.push(text)
      return true
    },
    runCommand: async () => ({ ok: true, message: "ok" }),
  }
  const session = new RemoteSession({
    config: makeConfig(),
    client,
    transport: fake.transport,
    runtime,
    delegate: {
      deliverTurn: async (turn) => void delivered.push({ invocationId: turn.invocationId, content: turn.content }),
      sessionControl: actuator,
      ...delegate,
    },
  })
  return { session, client, calls, fake, delivered, steered, interrupts, actuator }
}

describe("invocation source controls", () => {
  const claimDrain = (session: RemoteSession) =>
    (session as unknown as { claimDrain: () => Promise<boolean> }).claimDrain()

  test("authoritative claim loss during initial sync prevents all processing and terminal writes", async () => {
    const queue = [makeInvocation({ id: "binv_lost_before_start" })]
    const { session, fake, delivered, calls } = makeObservedControlSession(queue, {}, RUNTIME, async (params) =>
      params.callbacks.onClaimLost?.()
    )

    await claimDrain(session)

    expect(delivered).toEqual([])
    expect(calls.complete).toEqual([])
    expect(calls.fail).toEqual([])
    expect(fake.observations.get("binv_lost_before_start")?.disposed).toBe(true)
    expect(session.isInflight("binv_lost_before_start")).toBe(false)
    await session.shutdown()
  })

  test("observes before delivery, applies ordered live updates, and completes the latest revision", async () => {
    const queue = [makeInvocation({ id: "binv_live", promptMarkdown: "one", sourceRevision: 1 })]
    const { session, calls, fake, delivered, steered } = makeObservedControlSession(queue)

    await claimDrain(session)
    const observed = fake.observations.get("binv_live")!
    expect(delivered).toEqual([{ invocationId: "binv_live", content: "one" }])

    expect(await observed.update(plaintextUpdate({ promptMarkdown: "two" }))).toBe("applied")
    expect(await observed.update(plaintextUpdate({ sourceRevision: 3, promptMarkdown: "three" }))).toBe("applied")
    expect(steered).toEqual(["two", "three"])

    expect(await session.reply("binv_live", "done")).toEqual({ ok: true, message: "sent", closedTurn: true })
    expect(calls.complete.at(-1)?.body.sourceRevision).toBe(3)
    expect(observed.unregistered).toBe(true)
    await session.shutdown()
  })

  test("an update that wins while a reply is preparing attachments fences the old completion", async () => {
    const dir = mkdtempSync(join(tmpdir(), "remote-reply-race-"))
    const file = join(dir, "old.txt")
    writeFileSync(file, "old output")
    const queue = [makeInvocation({ id: "binv_reply_race", sourceRevision: 1 })]
    const { session, client, fake, calls } = makeObservedControlSession(queue)
    let uploadStarted = false
    let releaseUpload!: () => void
    ;(client as unknown as { uploadAttachment: () => Promise<Record<string, unknown>> }).uploadAttachment =
      async () => {
        uploadStarted = true
        await new Promise<void>((resolve) => {
          releaseUpload = resolve
        })
        return { id: "att_old", filename: "old.txt", mimeType: "text/plain", sizeBytes: 10 }
      }
    try {
      await claimDrain(session)
      const replying = session.reply("binv_reply_race", `old answer\nTHREA_ATTACH: ${file}`)
      await waitUntil(() => uploadStarted)
      const observed = fake.observations.get("binv_reply_race")!
      expect(await observed.update(plaintextUpdate({ promptMarkdown: "edited while replying" }))).toBe(
        "restart-required"
      )
      releaseUpload()

      expect(await replying).toEqual({ ok: false, message: "Request binv_reply_race is closed; its source changed." })
      expect(calls.complete).toEqual([])
      // Keep observing until PR3 has sent restartRequiredRevision and delivers
      // the backend's authoritative cancellation; unregistering here would
      // abort that handshake.
      expect(observed.unregistered).toBe(false)
      await observed.cancel()
    } finally {
      await session.shutdown()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("stale completion is terminal locally and never rearms old output", async () => {
    const queue = [makeInvocation({ id: "binv_stale", sourceRevision: 1 })]
    const { session, client, fake } = makeObservedControlSession(queue)
    ;(client as unknown as { complete: () => Promise<void> }).complete = async () => {
      throw new ThreaApiError("stale", 409, "INVOCATION_INPUT_STALE")
    }
    await claimDrain(session)
    const result = await session.reply("binv_stale", "captured old output")

    expect(result).toEqual({ ok: false, message: "Request binv_stale is closed; its source changed." })
    expect(session.isInflight("binv_stale")).toBe(false)
    expect(fake.observations.get("binv_stale")?.unregistered).toBe(true)
    expect((await session.reply("binv_stale", "retry")).retryable).not.toBe(true)
    await session.shutdown()
  })
})

describe("RemoteSession decisions", () => {
  function makeDecision(overrides: Partial<DecisionRequest> = {}): DecisionRequest {
    return {
      id: "dreq_1",
      workspaceId: "ws_1",
      streamId: "stream_root",
      requesterBotId: "bot_1",
      status: "open",
      title: "Run `Bash`?",
      options: [
        { id: "allow", label: "Allow", tone: "primary" },
        { id: "deny", label: "Deny", tone: "destructive" },
      ],
      allowNote: true,
      version: 1,
      ...overrides,
    }
  }

  /** A session whose client records decision calls; the socket push is delivered through the transport callback. */
  function decisionSession(
    overrides: {
      requestDecision?: (streamId: string, body: CreateDecisionRequestBody) => Promise<DecisionRequest>
      getDecision?: (id: string) => Promise<DecisionRequest>
      cancelDecision?: (id: string) => Promise<DecisionRequest>
      config?: Partial<RemoteSessionConfig>
      socketConnected?: boolean
    } = {}
  ) {
    const calls = {
      request: [] as Array<{ streamId: string; body: CreateDecisionRequestBody }>,
      get: [] as string[],
      cancel: [] as string[],
    }
    const { client, calls: base } = makeFakeClient()
    Object.assign(client as unknown as Record<string, unknown>, {
      requestDecision: async (streamId: string, body: CreateDecisionRequestBody) => {
        calls.request.push({ streamId, body })
        return overrides.requestDecision
          ? await overrides.requestDecision(streamId, body)
          : makeDecision({ externalRef: body.externalRef })
      },
      getDecision: async (id: string) => {
        calls.get.push(id)
        return overrides.getDecision ? await overrides.getDecision(id) : makeDecision()
      },
      cancelDecision: async (id: string) => {
        calls.cancel.push(id)
        return overrides.cancelDecision ? await overrides.cancelDecision(id) : makeDecision({ status: "cancelled" })
      },
    })
    const { transport } = makeFakeTransport()
    Object.assign(transport, { socketConnected: overrides.socketConnected ?? false })
    const session = new RemoteSession({
      config: makeConfig(overrides.config),
      client,
      delegate: { deliverTurn: async () => {} },
      runtime: RUNTIME,
      transport,
    })
    const internals = session as any
    const push = (payload: Record<string, unknown>) => internals.handleDecisionPush(payload)
    const poll = (): Promise<void> => internals.pollPendingDecisions()
    const pendingCount = (): number => internals.pendingDecisions.size
    const disconnect = () => {
      Object.assign(transport, { socketConnected: false })
      internals.handleTransportDisconnected()
    }
    return { session, calls, base, push, poll, pendingCount, transport, internals, disconnect }
  }

  const resolvedPush = (overrides: Record<string, unknown> = {}) => ({
    workspaceId: "ws_1",
    botId: "bot_1",
    streamId: "stream_root",
    runtimeSessionId: "rts-test",
    decisionId: "dreq_1",
    status: "resolved",
    optionId: "allow",
    note: "go ahead",
    version: 2,
    ...overrides,
  })

  /** The sealed path awaits real WebCrypto, so the card lands a few ticks after the call. */
  async function waitForRequest(calls: { request: unknown[] }): Promise<void> {
    for (let i = 0; i < 100 && calls.request.length === 0; i += 1) await new Promise((r) => setTimeout(r, 1))
  }

  /** Enough of a `TurnRoute` for a decision to find its sealing state and keep the turn alive. */
  function fakeRoute(responseStreamId: string, sealing: unknown) {
    return {
      state: "open",
      invocation: { id: "binv_sealed", responseStreamId, sealing },
      touchIdleTimeout: () => {},
      revoke: () => {},
    }
  }

  const input = {
    title: "Run `Bash`?",
    body: "Run a command",
    options: [
      { id: "allow", label: "Allow", tone: "primary" as const },
      { id: "deny", label: "Deny", tone: "destructive" as const },
    ],
    allowNote: true,
    externalRef: "krjtt",
    streamId: "stream_root",
  }

  test("a sealed turn seals the question and gets the answer's note back opened", async () => {
    const ssk = crypto.getRandomValues(new Uint8Array(32))
    const sealing = {
      streamId: "stream_root",
      replyKeyGeneration: 3,
      replySenderId: "bot_1",
      replySsk: ssk,
      callbackToken: "cbtok_1",
    }
    const { session, calls, push, internals } = decisionSession({
      requestDecision: async (_streamId, body) =>
        makeDecision({ id: body.decisionId!, streamId: "stream_thread", title: "\u200b" }),
    })
    internals.botId = "bot_1"
    // The card is posted on a thread whose key hangs off stream_root, so the
    // question's AAD must name the thread and the wrap still name the root.
    internals.inflight.set("binv_sealed", fakeRoute("stream_thread", sealing))

    const pending = session.requestDecision({ ...input, streamId: "stream_thread" })
    await waitForRequest(calls)
    const body = calls.request[0]!.body
    expect({ title: body.title, options: body.options, sealed: !!body.sealed }).toEqual({
      title: undefined,
      options: [
        { id: "allow", tone: "primary" },
        { id: "deny", tone: "destructive" },
      ],
      sealed: true,
    })
    expect(new TextDecoder().decode(base64ToBytes(body.sealed!.envelope.aad))).toBe(
      `stream_thread|decision|${body.decisionId}|bot_1`
    )
    expect(
      JSON.parse(
        await openMessageAsString({
          key: ssk,
          envelope: body.sealed!.envelope,
          ciphertext: base64ToBytes(body.sealed!.ciphertext),
        })
      )
    ).toEqual({
      title: "Run `Bash`?",
      bodyMarkdown: "Run a command",
      optionLabels: { allow: "Allow", deny: "Deny" },
    })

    const note = await sealMessage({
      key: ssk,
      keyGeneration: 3,
      payload: "only this once",
      aad: new TextEncoder().encode(`stream_thread|decision-note|${body.decisionId}|usr_1`),
    })
    push(
      resolvedPush({
        decisionId: body.decisionId,
        streamId: "stream_thread",
        note: null,
        noteCiphertext: bytesToBase64(note.ciphertext),
        noteEnvelope: note.envelope,
        decidedBy: "usr_1",
      })
    )
    const outcome = await pending
    expect(outcome.status === "resolved" && outcome.note).toBe("only this once")
    await session.shutdown()
  })

  test("should keep a turn blocked on an open card alive past the idle timeout when the socket is up", async () => {
    jest.useFakeTimers()
    const { session } = decisionSession({ socketConnected: true, config: { idleTimeoutMs: 1000 } })
    try {
      seedInflight(session, makeInvocation({ id: "binv_blocked", responseStreamId: "stream_root" }))
      const pending = session.requestDecision(input).catch(() => undefined)
      await flush()
      jest.advanceTimersByTime(700)
      await flush()
      jest.advanceTimersByTime(700)
      await flush()

      expect(session.isInflight("binv_blocked")).toBe(true)
      await session.shutdown()
      await pending
    } finally {
      jest.useRealTimers()
    }
  })

  test("posts the card with the session's runtime session id and resolves from the socket push", async () => {
    const { session, calls, push, pendingCount } = decisionSession()
    const pending = session.requestDecision(input)
    await Promise.resolve()
    expect(calls.request).toEqual([
      {
        streamId: "stream_root",
        body: {
          title: "Run `Bash`?",
          bodyMarkdown: "Run a command",
          options: input.options,
          allowNote: true,
          externalRef: "krjtt",
          runtimeSessionId: "rts-test",
        },
      },
    ])
    expect(pendingCount()).toBe(1)

    push(resolvedPush())
    // A second push for the settled decision is a no-op (the entry is gone).
    push(resolvedPush({ optionId: "deny" }))

    const outcome = await pending
    expect({
      status: outcome.status,
      ...(outcome.status === "resolved" ? { optionId: outcome.optionId, note: outcome.note } : {}),
    }).toEqual({
      status: "resolved",
      optionId: "allow",
      note: "go ahead",
    })
    expect(outcome.decision.version).toBe(2)
    expect(pendingCount()).toBe(0)
    await session.shutdown()
  })

  test("the GET backstop settles a decision whose push never arrived", async () => {
    const { session, calls, poll } = decisionSession({
      getDecision: async () =>
        makeDecision({ status: "resolved", version: 3, resolution: { optionId: "deny", decidedBy: "usr_1" } }),
    })
    const pending = session.requestDecision(input)
    await Promise.resolve()
    await poll()
    expect(calls.get).toEqual(["dreq_1"])
    expect(await pending).toEqual({
      status: "resolved",
      optionId: "deny",
      note: null,
      decision: expect.objectContaining({ status: "resolved", version: 3 }),
    })
    await session.shutdown()
  })

  test("shutdown abandons every pending decision and withdraws its card", async () => {
    const { session, calls, pendingCount } = decisionSession()
    const pending = session.requestDecision(input)
    await Promise.resolve()
    await session.shutdown()
    await expect(pending).rejects.toMatchObject({ name: "DecisionAbandonedError", decisionId: "dreq_1" })
    expect({ pending: pendingCount(), cancelled: calls.cancel }).toEqual({ pending: 0, cancelled: ["dreq_1"] })
  })
})

describe("RemoteSession.failTurn", () => {
  test("fails the in-flight turn with the runtime's reason and releases the route", async () => {
    const { client, calls } = makeFakeClient()
    const { transport } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_failturn" }))

    const handled = await session.failTurn("binv_failturn", "Hermes run failed: provider auth")

    expect({
      handled,
      inflight: session.isInflight("binv_failturn"),
      inflightCount: session.statusSnapshot.inflightCount,
      complete: calls.complete,
      fails: calls.fail.map(({ id, body }) => ({ id, errorMessage: body.errorMessage })),
    }).toEqual({
      handled: true,
      inflight: false,
      inflightCount: 0,
      complete: [],
      fails: [{ id: "binv_failturn", errorMessage: "Hermes run failed: provider auth" }],
    })
  })
})

describe("RemoteSession step lifecycle frames", () => {
  test("forwards started and finishing tool frames with phase and durationMs intact", async () => {
    const { client } = makeFakeClient()
    const { transport, steps } = makeFakeTransport()
    const session = makeSession(client, transport)
    seedInflight(session, makeInvocation({ id: "binv_tool" }))
    const frames = [
      { stepType: "tool_call", content: "Read a.ts", clientStepId: "step_a", phase: "started" as const },
      { stepType: "tool_call", content: "Read a.ts done", clientStepId: "step_a", durationMs: 1234 },
    ]

    await session.recordSteps("binv_tool", frames)

    expect(steps).toEqual([{ invocationId: "binv_tool", frames }])
    await session.shutdown()
  })
})

describe("parallel turns across streams", () => {
  const makeParallelSession = (queue: ClaimedInvocation[], options: Parameters<typeof makeQueuedSession>[1] = {}) =>
    makeQueuedSession(queue, { maxConcurrentTurns: 2, ...options })

  const FULL_CAPS = claimCapabilitiesFor("idle", { sessionControl: true })

  test("messages in two streams are both claimed and delivered, the second claim excluding the first stream", async () => {
    const h = makeParallelSession([plainMessage("binv_a", "stream_a"), plainMessage("binv_b", "stream_b")])

    await claimDrain(h.session)

    expect({
      delivered: h.delivered,
      drainClaims: h.drainClaims(),
      streams: h.session.statusSnapshot.inflightStreamIds,
    }).toEqual({
      delivered: ["binv_a", "binv_b"],
      drainClaims: [
        { caps: FULL_CAPS, exclude: undefined },
        { caps: FULL_CAPS, exclude: ["stream_a"] },
        { caps: ["session-control"], exclude: undefined },
      ],
      streams: ["stream_a", "stream_b"],
    })
  })

  test("/stop in one stream stops only that stream and the drain continues for other streams", async () => {
    const h = makeParallelSession([plainMessage("binv_a", "stream_a"), plainMessage("binv_b", "stream_b")], {
      maxConcurrentTurns: 3,
    })
    await claimDrain(h.session)
    h.queue.push(
      controlCommand("binv_stop", "stream_a", "stop"),
      plainMessage("binv_a2", "stream_a"),
      plainMessage("binv_c", "stream_c")
    )

    await claimDrain(h.session)

    expect({
      interrupts: h.interrupts,
      delivered: h.delivered,
      pending: h.queue.map((item) => item.id),
      completed: h.calls.complete.map((call) => call.id),
      inflight: [h.session.isInflight("binv_a"), h.session.isInflight("binv_b")],
    }).toEqual({
      interrupts: ["stream_a"],
      delivered: ["binv_a", "binv_b", "binv_c"],
      pending: ["binv_a2"],
      completed: ["binv_a", "binv_stop"],
      inflight: [false, true],
    })
  })

  test("should stop a mention-started channel turn when /stop is typed at the scratchpad root", async () => {
    const h = makeParallelSession([
      makeInvocation({
        id: "binv_mention",
        rootStreamId: "stream_channel",
        activeStreamId: "stream_channel",
        responseStreamId: "stream_channel",
        trigger: "mention",
      }),
    ])
    Object.assign(h.client as unknown as Record<string, unknown>, {
      createSession: async () => ({
        linkId: "brsl_1",
        rootStreamId: "stream_root",
        activeStreamId: "stream_root",
        runtimeSessionId: "rts-test",
        streamUrlPath: "/w/ws_1/s/stream_root",
      }),
    })
    await (h.session as unknown as { ensureLink: () => Promise<void> }).ensureLink()
    await claimDrain(h.session)
    h.queue.push(controlCommand("binv_stop", "stream_root", "stop"))

    await claimDrain(h.session)

    expect({ interrupts: h.interrupts, completed: h.calls.complete.map((call) => call.id) }).toEqual({
      interrupts: ["stream_channel"],
      completed: ["binv_mention", "binv_stop"],
    })
    await h.session.shutdown()
  })

  test("at capacity claims only session control and goes busy; one settle restores full caps", async () => {
    const h = makeParallelSession([plainMessage("binv_a", "stream_a"), plainMessage("binv_b", "stream_b")])
    await claimDrain(h.session)
    const busyPresence = h.fake.presence.at(-1)?.status

    await h.session.reply("binv_a", "done")
    await waitUntil(() => h.drainClaims().length === 4)

    expect({ busyPresence, afterSettle: h.drainClaims()[3], presence: h.fake.presence.at(-1)?.status }).toEqual({
      busyPresence: "busy",
      afterSettle: { caps: FULL_CAPS, exclude: ["stream_b"] },
      presence: "available",
    })
  })
})

describe("RemoteSession sealed keyring", () => {
  test("a revoke drops that scratchpad's key and re-advertises what is left", async () => {
    const dir = mkdtempSync(join(tmpdir(), "revoke-keyring-"))
    const { client } = makeFakeClient()
    const { transport, presence } = makeFakeTransport()
    const session = new RemoteSession({
      config: makeConfig({ keyScope: "stream", keyStore: "file", keyDir: dir }),
      client,
      delegate: { deliverTurn: async () => {} },
      runtime: RUNTIME,
      transport,
    })

    try {
      await (session as any).keyGrantedStreams(["stream_a", "stream_b"])
      await (session as any).keyRevokedStream("stream_a")

      // Presence is where the server learns which keys are live, and an
      // advertised keyring REPLACES the stored one — so the revoke has to reach
      // it, or the owner keeps wrapping new generations to a key that is gone.
      const advertised = presence.map((body) =>
        ((body.e2eKeys as Array<{ streamId?: string }> | undefined) ?? []).map((key) => key.streamId)
      )
      expect(advertised).toEqual([["stream_a", "stream_b"], ["stream_b"]])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test("should carry the keyring on the first presence and on every hello when the session starts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "start-keyring-"))
    const presences: Array<Record<string, unknown>> = []
    const hellos: Array<Record<string, unknown>> = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      if (String(input).endsWith("/bot-runtime/presence")) presences.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as unknown as typeof fetch)
    const client = {
      ...makeFakeClient().client,
      getMe: async () => ({ kind: "bot" }),
      createSession: async () => ({
        linkId: "brsl_1",
        rootStreamId: "stream_root",
        activeStreamId: "stream_root",
        runtimeSessionId: "rts-test",
        streamUrlPath: "/w/ws_1/s/stream_root",
      }),
    } as unknown as ThreaClient
    const session = new RemoteSession({
      config: makeConfig({ keyStore: "file", keyDir: dir }),
      client,
      delegate: { deliverTurn: async () => {} },
      runtime: RUNTIME,
    })
    try {
      await session.start()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const transport = (session as any).transport
      transport.socket = {
        timeout: () => ({ emit: (_event: string, payload: Record<string, unknown>) => void hellos.push(payload) }),
        emit: () => {},
        on: () => {},
        removeAllListeners: () => {},
        disconnect: () => {},
      }
      transport.sendHello()

      const keys = [{ keyId: expect.stringMatching(/^bik_/), publicKey: expect.any(String) }]
      expect({ presence: presences[0]?.e2eKeys, hello: hellos[0]?.e2eKeys }).toEqual({ presence: keys, hello: keys })
    } finally {
      await session.shutdown()
      fetchSpy.mockRestore()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("session-control options", () => {
  /** A session `start()` can drive end to end: file keys, a bot principal and a link the server grants. */
  function makeStartableSession(sessionControl: SessionControlActuator, linkGate?: Promise<void>) {
    const keyDir = mkdtempSync(join(tmpdir(), "session-control-options-"))
    const client = {
      ...makeFakeClient().client,
      getMe: async () => ({ kind: "bot" }),
      createSession: async () => {
        await linkGate
        return {
          linkId: "brsl_1",
          rootStreamId: "stream_root",
          activeStreamId: "stream_root",
          runtimeSessionId: "rts-test",
          streamUrlPath: "/w/ws_1/s/stream_root",
        }
      },
    } as unknown as ThreaClient
    const { transport, presence } = makeFakeTransport()
    let connects = 0
    transport.connect = async () => {
      connects += 1
    }
    const logs: string[] = []
    const session = new RemoteSession({
      config: makeConfig({ keyStore: "file", keyDir }),
      client,
      delegate: { deliverTurn: async () => {}, sessionControl },
      runtime: RUNTIME,
      transport,
      log: (message) => logs.push(message),
    })
    return {
      session,
      transport,
      connects: () => connects,
      controlLogs: () => logs.filter((message) => message.startsWith("session-control")),
      pickerOptions: () =>
        presence.map((body) => (body.capabilities as { modelSuggestions?: unknown }).modelSuggestions),
      cleanup: () => rmSync(keyDir, { recursive: true, force: true }),
    }
  }

  function modelControl(
    loadOptions: () => Promise<void>,
    suggestions: () => unknown[] = () => []
  ): SessionControlActuator {
    return {
      commands: ["model"],
      get modelSuggestions() {
        return suggestions() as SessionControlActuator["modelSuggestions"]
      },
      loadOptions,
      interrupt: () => true,
      runCommand: async () => ({ ok: true, message: "ok" }),
    }
  }

  test("retries a runtime that was not up yet and republishes presence once its options load", async () => {
    jest.useFakeTimers()
    let suggestions: { value: string; label: string }[] = []
    let loads = 0
    const h = makeStartableSession(
      modelControl(
        async () => {
          loads += 1
          if (loads === 1) throw new Error("connect ECONNREFUSED")
          suggestions = [{ value: "opus", label: "Opus" }]
        },
        () => suggestions
      )
    )
    try {
      await h.session.start()
      const atStart = h.pickerOptions()

      jest.advanceTimersByTime(2_000)
      await flush()

      expect({ atStart, afterRetry: h.pickerOptions(), logs: h.controlLogs() }).toEqual({
        atStart: [[]],
        afterRetry: [[], [{ value: "opus", label: "Opus" }]],
        logs: [
          "session-control options unavailable, retrying in 2000ms: connect ECONNREFUSED",
          "session-control options loaded on attempt 2",
        ],
      })
    } finally {
      await h.session.shutdown()
      jest.useRealTimers()
      h.cleanup()
    }
  })
})

describe("runtime run adoption", () => {
  function setup(
    onSync?: (params: ObserveClaimParams) => void | Promise<void>,
    steer?: SessionControlActuator["steer"]
  ) {
    const fake = makeFakeClient()
    const wire = makeFakeTransport(onSync)
    const deliveries: DeliveredTurn[] = []
    const interrupts: string[] = []
    const session = makeSession(fake.client, wire.transport, {
      deliverTurn: async (turn) => {
        deliveries.push(turn)
      },
      sessionControl: {
        commands: ["stop"],
        steer,
        interrupt: (streamId) => {
          interrupts.push(streamId ?? "")
          return true
        },
        runCommand: async () => ({ ok: true }),
      },
    })
    Object.assign(session, { link: { rootStreamId: "stream_root" } })
    const invocation = {
      ...makeInvocation({}),
      sourceMessageId: null,
      sourceRevision: 0,
      trigger: "runtime-origin" as const,
    }
    const adopt = spyOn(fake.client, "adoptRuntimeRun").mockResolvedValue({ status: "claimed", invocation })
    return { ...fake, ...wire, session, deliveries, interrupts, invocation, adopt }
  }
  const input = { responseStreamId: "stream_root", externalRunId: "run_1", attachmentRequestId: "request_1" }

  for (const mode of ["steer", "defer", "enqueue"] as const) {
    test(`should preserve an in-flight ordinary claim when adoption wins (${mode})`, async () => {
      const steers: string[] = []
      const f = setup(undefined, async (content) => {
        steers.push(content)
        return mode !== "defer"
      })
      const pendingClaim = gate()
      const ordinary =
        mode === "enqueue" ? enqueuedMessage("binv_input", "stream_root") : plainMessage("binv_input", "stream_root")
      const claim = spyOn(f.client, "claim").mockImplementationOnce(async () => {
        await pendingClaim.promise
        return ordinary
      })
      try {
        const draining = claimDrain(f.session)
        await flush()
        expect(claim.mock.calls[0]?.[0].excludeResponseStreamIds ?? []).toEqual([])
        await f.session.adoptRuntimeRun(input)
        pendingClaim.open()
        await draining
        expect({ deliveries: f.deliveries, failed: f.calls.fail }).toEqual({ deliveries: [], failed: [] })
        expect(steers).toEqual(mode === "enqueue" ? [] : ["binv_input"])
        await f.session.reply(f.invocation.id, "Attached work finished")
        await flush()
        if (mode === "steer") {
          expect(f.calls.complete.find((call) => call.id === ordinary.id)?.body).toMatchObject({ noResponse: true })
          expect(f.deliveries).toEqual([])
        } else {
          await waitUntil(() => f.deliveries.length > 0)
          expect(f.deliveries.map((turn) => turn.invocationId)).toEqual([ordinary.id])
        }
      } finally {
        pendingClaim.open()
        await f.session.shutdown()
      }
    })
  }

  test("should reuse one observed route for concurrent adoption and complete through existing output", async () => {
    let syncs = 0
    const f = setup(() => {
      syncs += 1
    })
    try {
      const [first, second] = await Promise.all([f.session.adoptRuntimeRun(input), f.session.adoptRuntimeRun(input)])
      expect(first.status).toBe("claimed")
      if (first.status !== "claimed" || second.status !== "claimed") throw new Error("not claimed")
      expect(second.signal).toBe(first.signal)
      expect({ observers: f.observations.size, syncs }).toEqual({ observers: 1, syncs: 1 })
      expect(f.observations.get(f.invocation.id)?.params).toMatchObject({ claimTtlSeconds: 120, sourceRevision: 0 })
      expect(await f.session.recordSteps(f.invocation.id, [{ stepType: "thinking", content: "Following work" }])).toBe(
        true
      )
      expect(await f.session.reply(f.invocation.id, "Finished")).toMatchObject({ ok: true })
      expect(f.calls.complete[0]).toMatchObject({ id: f.invocation.id, body: { finalMessageMarkdown: "Finished" } })
      expect(first.signal.aborted).toBe(true)
      expect({ deliveries: f.deliveries, interrupts: f.interrupts }).toEqual({ deliveries: [], interrupts: [] })
      expect(f.observations.get(f.invocation.id)?.unregistered).toBe(true)
    } finally {
      await f.session.shutdown()
    }
  })

  test("should fence lost ownership without interrupting native work", async () => {
    const f = setup()
    try {
      const result = await f.session.adoptRuntimeRun(input)
      if (result.status !== "claimed") throw new Error("not claimed")
      await f.observations.get(f.invocation.id)!.lose()
      expect(result.signal.aborted).toBe(true)
      expect(await f.session.recordSteps(f.invocation.id, [{ stepType: "thinking", content: "late" }])).toBe(false)
      expect(f.interrupts).toEqual([])
    } finally {
      await f.session.shutdown()
    }
  })
})

describe("RemoteSession.react", () => {
  test("sets the named message's reaction, and clears it on remove", async () => {
    const { client } = makeFakeClient()
    const reactions: Array<{ messageId: string; emoji: string; present: boolean }> = []
    Object.assign(client as unknown as Record<string, unknown>, {
      setReaction: async (messageId: string, emoji: string, present: boolean) => {
        reactions.push({ messageId, emoji, present })
      },
    })
    const session = makeSession(client, makeFakeTransport().transport)
    await session.react({ emoji: ":tada:", messageId: "msg_1" })
    await session.react({ emoji: ":tada:", messageId: "msg_2", remove: true })
    expect(reactions).toEqual([
      { messageId: "msg_1", emoji: ":tada:", present: true },
      { messageId: "msg_2", emoji: ":tada:", present: false },
    ])
  })
})
