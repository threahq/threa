import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { createModelRegistry } from "@threahq/agent-runtime"
import {
  AgentSessionStatuses,
  AuthorTypes,
  ENCLAVE_CALLBACK_TOKEN_HEADER,
  type EnclaveSessionAssignment,
} from "@threahq/types"
import type { RawChatFn, RawChatRequest, RawChatResult } from "@threahq/enclave/src/llm"
import { runEnclaveTurn } from "@threahq/enclave/src/agent/run-turn"
import type { EnclaveKeyPair } from "@threahq/enclave/src/keystore"
import { addTestMember, setupIsolatedTestDatabase, withTransaction } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { AgentSessionRepository } from "../../src/features/agents"
import { EventService } from "../../src/features/messaging"
import { AISpendGate, WorkspaceAIResidencyPolicy } from "../../src/features/ai-usage"
import {
  EnclaveClaimService,
  EnclaveInvocationsRepository,
  EnclaveRuntimesService,
  createEnclaveSessionHandlers,
} from "../../src/features/enclave-runtimes"
import { UserPreferencesService } from "../../src/features/user-preferences"
import { enclaveInvocationId, messageId, sessionId, streamId, userId, workspaceId } from "../../src/lib/id"
import { createModelCallTracker } from "../../evals/framework/runner"
import { createUsageAccumulator, type EvalContext } from "../../evals/framework/types"
import { stubStorage } from "../../evals/suites/companion/shared"
import type { CompanionInput } from "../../evals/suites/companion/cases"
import {
  createEvalEnclaveKeyPair,
  pinAriadneToEvalModel,
  postSealedMessage,
  seedSealedScratchpad,
} from "../../evals/suites/companion/sealed-delivery"

const PAGE_URL = "https://93.184.216.34/tide-tables"
const PAGE_MARKER = "TIDE-MARKER-4b7e"

function textReply(text: string): RawChatResult {
  return { message: { content: text }, model: "stub/model", usage: { prompt_tokens: 10, completion_tokens: 5 } }
}

function readUrlCall(url: string): RawChatResult {
  return {
    message: {
      content: null,
      tool_calls: [
        { id: "call_tides", type: "function", function: { name: "read_url", arguments: JSON.stringify({ url }) } },
      ],
    },
    model: "stub/model",
    usage: { prompt_tokens: 10, completion_tokens: 5 },
  }
}

function scriptedChat(script: RawChatResult[]): { rawChat: RawChatFn; seen: RawChatRequest[] } {
  const seen: RawChatRequest[] = []
  const rawChat: RawChatFn = async (req) => {
    seen.push(req)
    return script.shift() ?? textReply("{}")
  }
  return { rawChat, seen }
}

async function withStubbedPage<T>(run: () => Promise<T>): Promise<T> {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(`<html><body><p>Spring tides tonight. ${PAGE_MARKER}</p></body></html>`, {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as unknown as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}

describe("an encrypted scratchpad's next turn", () => {
  let pool: Pool
  let cleanup: () => Promise<void>

  beforeAll(async () => {
    const isolated = await setupIsolatedTestDatabase("enclave_session_replay")
    pool = isolated.pool
    cleanup = isolated.cleanup
  }, 120_000)

  afterAll(async () => cleanup(), 120_000)

  async function evalContext(): Promise<EvalContext> {
    const workspace = workspaceId()
    const workosUserId = userId()
    const member = await withTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: workspace,
        name: "Replay",
        slug: workspace,
        createdBy: workosUserId,
      })
      return addTestMember(client, workspace, workosUserId)
    })
    const usage = createUsageAccumulator()
    return {
      pool,
      workspaceId: workspace,
      userId: member.id,
      permutation: { model: "openrouter:anthropic/claude-haiku-5.5" },
      usage,
      trackModelCall: createModelCallTracker(usage),
      signal: new AbortController().signal,
    } as unknown as EvalContext
  }

  async function runTurn(
    ctx: EvalContext,
    keyPair: EnclaveKeyPair,
    stream: { streamId: string; ssk: Uint8Array },
    text: string,
    rawChat: RawChatFn
  ): Promise<EnclaveSessionAssignment> {
    const triggerId = await postSealedMessage(ctx, stream, { id: ctx.userId, type: AuthorTypes.USER }, text)
    await EnclaveInvocationsRepository.insertPending(pool, {
      id: enclaveInvocationId(),
      workspaceId: ctx.workspaceId,
      streamId: stream.streamId,
      rootStreamId: stream.streamId,
      messageId: triggerId,
      triggeredBy: ctx.userId,
    })
    const claims = new EnclaveClaimService({
      pool,
      storage: stubStorage,
      userPreferencesService: new UserPreferencesService(pool),
      spendGate: new AISpendGate({ pool }),
      modelPlacement: {
        modelRegistry: createModelRegistry(),
        aiResidency: new WorkspaceAIResidencyPolicy({ pool }),
        loadModelEntitlements: async () => ({ premiumModels: true, lockedModels: true }),
      },
    })
    const assignment = await claims.claimTurn(keyPair.keyId)
    if (!assignment) throw new Error("expected the enclave key to claim the turn")

    const handlers = createEnclaveSessionHandlers({
      pool,
      io: { to: () => ({ emit: () => undefined }) } as never,
      eventService: new EventService(pool),
      costService: { recordUsage: async () => undefined } as never,
      modelRegistry: createModelRegistry(),
    })
    const callback = (body: unknown) => {
      const req = {
        params: { id: assignment.sessionId },
        header: (name: string) => (name === ENCLAVE_CALLBACK_TOKEN_HEADER ? assignment.callbackToken : undefined),
        body,
      } as unknown as Request
      const res = { status: () => res, json: () => res, end: () => res } as unknown as Response
      return { req, res }
    }

    const result = await withStubbedPage(() =>
      runEnclaveTurn(
        {
          keyPair,
          rawChat,
          onMessage: async (reply) => {
            const { req, res } = callback(reply)
            await handlers.message(req, res)
          },
          onStepStarted: async () => {},
          onStep: async () => {},
          onSubstep: async () => {},
        },
        assignment
      )
    )
    const { req, res } = callback(result)
    await handlers.complete(req, res)
    return assignment
  }

  test("should show Ariadne her previous turn's tool result when she answers the next message in an encrypted scratchpad", async () => {
    const ctx = await evalContext()
    await pinAriadneToEvalModel(ctx)
    const keyPair = await createEvalEnclaveKeyPair()
    await new EnclaveRuntimesService(pool).registerKey(keyPair)
    const stream = await seedSealedScratchpad({ timezone: "UTC" } as CompanionInput, ctx, keyPair)

    const first = scriptedChat([readUrlCall(PAGE_URL), textReply("Spring tides are tonight.")])
    await runTurn(ctx, keyPair, stream, `What do the tide tables at ${PAGE_URL} say?`, first.rawChat)
    expect(JSON.stringify(first.seen[1]?.messages)).toContain(PAGE_MARKER)

    const second = scriptedChat([textReply("It was the spring tide marker.")])
    const assignment = await runTurn(ctx, keyPair, stream, "Which marker did that page show?", second.rawChat)

    expect(assignment.priorTranscripts).toHaveLength(1)
    const turnTwo = JSON.stringify(second.seen[0]?.messages)
    expect(turnTwo).toContain("call_tides")
    expect(turnTwo).toContain(PAGE_MARKER)
    expect(turnTwo).toContain("Which marker did that page show?")
    expect(turnTwo.split("What do the tide tables at")).toHaveLength(2)
  }, 60_000)

  test("should leave a message the user deleted after Ariadne's turn out of her next turn in an encrypted scratchpad", async () => {
    const ctx = await evalContext()
    await pinAriadneToEvalModel(ctx)
    const keyPair = await createEvalEnclaveKeyPair()
    await new EnclaveRuntimesService(pool).registerKey(keyPair)
    const stream = await seedSealedScratchpad({ timezone: "UTC" } as CompanionInput, ctx, keyPair)

    const first = scriptedChat([readUrlCall(PAGE_URL), textReply("Spring tides are tonight.")])
    const firstAssignment = await runTurn(
      ctx,
      keyPair,
      stream,
      `What do the tide tables at ${PAGE_URL} say?`,
      first.rawChat
    )
    await new EventService(pool).deleteMessageForPrincipal(
      { kind: "user", userId: ctx.userId },
      {
        workspaceId: ctx.workspaceId,
        messageId: firstAssignment.prompt.messageId,
        streamId: stream.streamId,
        actorId: ctx.userId,
      }
    )

    const second = scriptedChat([textReply("It was the spring tide marker.")])
    const assignment = await runTurn(ctx, keyPair, stream, "Which marker did that page show?", second.rawChat)

    expect(assignment.deletedMessageIds).toEqual([firstAssignment.prompt.messageId])
    const turnTwo = JSON.stringify(second.seen[0]?.messages)
    expect(turnTwo).toContain(PAGE_MARKER)
    expect(turnTwo).toContain("[Message deleted]")
    expect(turnTwo).not.toContain("What do the tide tables at")
  }, 60_000)

  describe("choosing which sealed transcripts to replay", () => {
    const stream = streamId()
    const persona = "persona_replay"
    const envelope = { v: 2, keyGeneration: 0, iv: "aXY=", aad: "YWFk" }

    async function seedSession(params: { bytes: number; personaId?: string; sealed?: boolean; complete?: boolean }) {
      const id = sessionId()
      await AgentSessionRepository.insert(pool, {
        id,
        workspaceId: "ws_replay",
        streamId: stream,
        personaId: params.personaId ?? persona,
        triggerMessageId: messageId(),
        status: AgentSessionStatuses.RUNNING,
      })
      if (params.complete === false) return id
      await AgentSessionRepository.completeSession(pool, "ws_replay", id, {
        lastSeenSequence: 3n,
        sentMessageIds: [`msg_reply_${id}`],
        sealedTranscript:
          params.sealed === false ? null : { ciphertext: Buffer.alloc(params.bytes, 1).toString("base64"), envelope },
      })
      return id
    }

    test("should keep the newest transcripts while they fit the byte budget and the count", async () => {
      const oldest = await seedSession({ bytes: 1 })
      const large = await seedSession({ bytes: 80 })
      await seedSession({ bytes: 5, personaId: "persona_other" })
      await seedSession({ bytes: 5, sealed: false })
      const recent = await seedSession({ bytes: 10 })
      const newest = await seedSession({ bytes: 10 })
      await seedSession({ bytes: 5, complete: false })

      const replay = (budgetBytes: number, limit: number) =>
        AgentSessionRepository.findSealedTranscriptsForReplay(pool, "ws_replay", {
          streamId: stream,
          personaId: persona,
          budgetBytes,
          limit,
        }).then((rows) => rows.map((row) => row.sessionId))

      expect(await replay(100, 10)).toEqual([newest, recent, large])
      expect(await replay(101, 10)).toEqual([newest, recent, large, oldest])
      expect(await replay(101, 2)).toEqual([newest, recent])
      expect(await replay(9, 10)).toEqual([])
    })
  })
})
