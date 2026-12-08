import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { ContextIntents, ContextRefKinds, type ContextRef } from "@threahq/types"
import { precomputeRefSummaries } from "./precompute-service"
import { ThreadResolver } from "./resolvers/thread-resolver"
import { SummaryRepository } from "./summary-repository"
import * as dbModule from "../../../db"

function makeItems(count: number, chars: number) {
  return Array.from({ length: count }, (_, i) => ({
    messageId: `msg_${i}`,
    authorId: "usr_1",
    authorName: "Alice",
    contentMarkdown: "x".repeat(chars),
    createdAt: "2026-04-22T09:00:00Z",
    editedAt: null,
    sequence: BigInt(i),
  }))
}

function makeAi(generateImpl?: () => Promise<{ value: string }>) {
  return {
    generateText: mock(generateImpl ?? (async () => ({ value: "summary text" }))),
    parseModel: mock(() => ({ modelId: "m", modelProvider: "p", modelName: "n" })),
  } as any
}

function stubWithClient() {
  // `withClient` acquires a PoolClient and releases on return. For tests we
  // just pass the pool through — resolvers call `db.query(...)` which
  // pg.Pool and pg.PoolClient both implement.
  spyOn(dbModule, "withClient").mockImplementation(async (pool: any, fn: any) => fn(pool))
}

describe("precomputeRefSummaries", () => {
  afterEach(() => {
    mock.restore()
  })

  it("returns status=inline and writes no summary for a small DISCUSS_THREAD slice", async () => {
    stubWithClient()
    spyOn(ThreadResolver, "assertAccess").mockResolvedValue(undefined)
    spyOn(ThreadResolver, "fetch").mockResolvedValue({
      items: makeItems(2, 100),
      inputs: [
        { messageId: "msg_0", contentFingerprint: "f0", editedAt: null, deleted: false },
        { messageId: "msg_1", contentFingerprint: "f1", editedAt: null, deleted: false },
      ],
      fingerprint: "fp_small",
      tailMessageId: "msg_1",
      focalMessageId: null,
      viewport: null,
      sourceStreamId: "stream_src",
    })
    const upsert = spyOn(SummaryRepository, "upsert")
    const find = spyOn(SummaryRepository, "find")

    const ai = makeAi()
    const refs: ContextRef[] = [{ kind: ContextRefKinds.THREAD, streamId: "stream_src" }]
    const results = await precomputeRefSummaries(
      { pool: {} as any, ai },
      { workspaceId: "ws_1", userId: "usr_1", intent: ContextIntents.DISCUSS_THREAD, refs }
    )

    expect(results).toHaveLength(1)
    expect(results[0].status).toBe("inline")
    expect(results[0].refKey).toBe("thread:stream_src")
    expect(results[0].fingerprint).toBe("fp_small")
    expect(results[0].itemCount).toBe(2)
    expect(upsert).not.toHaveBeenCalled()
    expect(find).not.toHaveBeenCalled()
    expect(ai.generateText).not.toHaveBeenCalled()
  })

  it("propagates access errors from the resolver (INV-8 boundary)", async () => {
    stubWithClient()
    const err = Object.assign(new Error("No access to context source stream"), {
      status: 403,
      code: "CONTEXT_SOURCE_FORBIDDEN",
    })
    spyOn(ThreadResolver, "assertAccess").mockRejectedValue(err)
    const fetchSpy = spyOn(ThreadResolver, "fetch")

    const ai = makeAi()
    const refs: ContextRef[] = [{ kind: ContextRefKinds.THREAD, streamId: "stream_src" }]

    await expect(
      precomputeRefSummaries(
        { pool: {} as any, ai },
        { workspaceId: "ws_1", userId: "usr_1", intent: ContextIntents.DISCUSS_THREAD, refs }
      )
    ).rejects.toThrow("No access to context source stream")

    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("throws CONTEXT_INTENT_KIND_MISMATCH when an intent does not support the ref kind", async () => {
    stubWithClient()
    const assertAccess = spyOn(ThreadResolver, "assertAccess")
    const refs = [{ kind: "memo", memoId: "memo_1" } as unknown as ContextRef]

    const ai = makeAi()
    await expect(
      precomputeRefSummaries(
        { pool: {} as any, ai },
        { workspaceId: "ws_1", userId: "usr_1", intent: ContextIntents.DISCUSS_THREAD, refs }
      )
    ).rejects.toThrow(/does not support ref kind/)
    expect(assertAccess).not.toHaveBeenCalled()
  })
})
