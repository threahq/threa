import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Request, Response } from "express"
import type { Pool } from "pg"
import { Visibilities } from "@threahq/types"
import { StreamRepository, type Stream } from "./repository"
import { createStreamBriefHandlers } from "./brief-handlers"
import type { StreamBriefService } from "./brief-service"
import type { StreamBrief } from "./brief-repository"

function fakeBriefServiceUpdateResult(overrides: Partial<StreamBrief> = {}): StreamBrief {
  return {
    id: "sbrf_01",
    workspaceId: "ws_1",
    streamId: "stream_chan",
    content: "Goal: ship v2",
    version: 1,
    updatedByKind: "user",
    updatedById: "usr_1",
    createdAt: new Date("2026-07-01T00:00:00Z"),
    updatedAt: new Date("2026-07-05T00:00:00Z"),
    ...overrides,
  }
}

function fakeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: "stream_chan",
    workspaceId: "ws_1",
    rootStreamId: null,
    visibility: Visibilities.PUBLIC,
    ...overrides,
  } as Stream
}

function fakeReq(overrides: Partial<{ params: object; body: object }> = {}): Request {
  return {
    user: { id: "usr_1" },
    workspaceId: "ws_1",
    params: { streamId: "stream_chan" },
    body: {},
    ...overrides,
  } as unknown as Request
}

function fakeRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(payload: unknown) {
      this.body = payload
      return this
    },
  }
  return res as typeof res & Response
}

function makeHandlers(service: Partial<StreamBriefService>, readableStreamId = "stream_chan") {
  const pool = {
    query: async ({ text }: { text: string }) => {
      if (!text.includes("s.id = ANY(")) throw new Error(`Unstubbed query: ${text}`)
      return { rows: [{ id: readableStreamId }] }
    },
  } as unknown as Pool
  return createStreamBriefHandlers({
    pool,
    streamBriefService: service as StreamBriefService,
  })
}

describe("stream brief handlers", () => {
  afterEach(() => mock.restore())

  it("GET hides streams the caller cannot access behind a 404", async () => {
    spyOn(StreamRepository, "findById").mockResolvedValue(null)
    const handlers = makeHandlers({})

    await expect(handlers.get(fakeReq(), fakeRes())).rejects.toMatchObject({
      status: 404,
      code: "STREAM_NOT_FOUND",
    })
  })

  it("GET on a thread returns the ROOT stream's brief (threads inherit, INV-62)", async () => {
    const thread = fakeStream({ id: "stream_thread", rootStreamId: "stream_root" })
    const root = fakeStream({ id: "stream_root" })
    spyOn(StreamRepository, "findById").mockImplementation(async (_db, _workspaceId, id) =>
      id === "stream_thread" ? thread : root
    )
    const get = mock(async (_params: { workspaceId: string; streamId: string }) => null)
    const handlers = makeHandlers({ get } as unknown as Partial<StreamBriefService>, "stream_thread")

    const res = fakeRes()
    await handlers.get(fakeReq({ params: { streamId: "stream_thread" } }), res)

    expect(get.mock.calls[0]?.[0]).toEqual({ workspaceId: "ws_1", streamId: "stream_root" })
    expect(res.body).toEqual({ brief: null })
  })

  it("PUT surfaces a lost optimistic-concurrency race as 409 carrying the fresh brief", async () => {
    spyOn(StreamRepository, "findById").mockResolvedValue(fakeStream())
    const current = fakeBriefServiceUpdateResult({ version: 5 })
    const update = mock(async () => ({ outcome: "version_conflict" as const, current }))
    const handlers = makeHandlers({ update } as unknown as Partial<StreamBriefService>)

    const req = fakeReq({ body: { content: "stale", version: 3 } })
    await expect(handlers.put(req, fakeRes())).rejects.toMatchObject({
      status: 409,
      code: "BRIEF_VERSION_CONFLICT",
      details: { current },
    })
  })
})
