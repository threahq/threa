import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { Request, Response } from "express"
import { createPublicApiHandlers, type PublicApiDeps } from "./handlers"
import { StreamRepository, type StreamService } from "../streams"

const ARCHIVED_AT = new Date("2026-09-18T09:00:00.000Z")

function createResponse(): { res: Response; getBody: () => unknown } {
  let body: unknown
  const res = {} as Response
  res.status = mock(() => res) as unknown as Response["status"]
  res.json = mock((payload: unknown) => {
    body = payload
    return res
  }) as unknown as Response["json"]
  return { res, getBody: () => body }
}

function fakeStream(overrides: Record<string, unknown> = {}) {
  return {
    id: "stream_1",
    workspaceId: "ws_1",
    type: "scratchpad",
    displayName: "Agent scratchpad",
    slug: null,
    description: null,
    descriptionJson: null,
    visibility: "private",
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    memoryMode: "auto",
    createdBy: "usr_1",
    createdAt: new Date("2026-09-18T08:00:00.000Z"),
    updatedAt: new Date("2026-09-18T08:00:00.000Z"),
    archivedAt: null,
    ...overrides,
  }
}

function createHandlers(streamService: Partial<StreamService>, botAccess: { isStreamAccessibleForBot?: boolean } = {}) {
  const deps: PublicApiDeps = {
    eventService: {} as PublicApiDeps["eventService"],
    streamService: streamService as StreamService,
    searchService: {} as PublicApiDeps["searchService"],
    memoExplorerService: {} as PublicApiDeps["memoExplorerService"],
    preparedRecall: {} as PublicApiDeps["preparedRecall"],
    attachmentService: {} as PublicApiDeps["attachmentService"],
    botChannelService: {
      isStreamAccessibleForBot: mock(() => Promise.resolve(botAccess.isStreamAccessibleForBot ?? true)),
    } as unknown as PublicApiDeps["botChannelService"],
    botRuntimeService: {} as PublicApiDeps["botRuntimeService"],
    labelService: {} as PublicApiDeps["labelService"],
    labelAssignmentService: {} as PublicApiDeps["labelAssignmentService"],
    pool: {} as PublicApiDeps["pool"],
    io: {} as PublicApiDeps["io"],
  }
  return createPublicApiHandlers(deps)
}

function userRequest(): Request {
  return {
    workspaceId: "ws_1",
    params: { streamId: "stream_1" },
    userApiKey: { id: "key_1" },
    user: { id: "usr_1", name: "Tester" },
  } as unknown as Request
}

describe("public API archiveStream / unarchiveStream", () => {
  afterEach(() => mock.restore())
  beforeEach(() => {
    spyOn(StreamRepository, "filterEffectivelyArchivedIds").mockResolvedValue([])
  })

  it("archives as the key owner and returns the archived stream", async () => {
    const setStreamArchived = mock(() => Promise.resolve(fakeStream({ archivedAt: ARCHIVED_AT })))
    const handlers = createHandlers({
      tryAccess: mock(() => Promise.resolve(fakeStream())),
      setStreamArchived,
    } as unknown as StreamService)

    const { res, getBody } = createResponse()
    await handlers.archiveStream(userRequest(), res)

    expect(setStreamArchived).toHaveBeenCalledWith("ws_1", "stream_1", { kind: "user", userId: "usr_1" }, true)
    expect(getBody()).toEqual({
      data: {
        id: "stream_1",
        type: "scratchpad",
        displayName: "Agent scratchpad",
        visibility: "private",
        memoryMode: "auto",
        createdAt: "2026-09-18T08:00:00.000Z",
        archivedAt: ARCHIVED_AT.toISOString(),
        archived: true,
      },
    })
  })

  it("unarchives an archived stream the key can read", async () => {
    const setStreamArchived = mock(() => Promise.resolve(fakeStream({ archivedAt: null })))
    const handlers = createHandlers({
      tryAccess: mock(() => Promise.resolve(fakeStream({ archivedAt: ARCHIVED_AT }))),
      setStreamArchived,
    } as unknown as StreamService)

    const { res, getBody } = createResponse()
    await handlers.unarchiveStream(userRequest(), res)

    expect(setStreamArchived).toHaveBeenCalledWith("ws_1", "stream_1", { kind: "user", userId: "usr_1" }, false)
    expect(getBody()).toMatchObject({ data: { id: "stream_1" } })
    expect((getBody() as { data: Record<string, unknown> }).data.archivedAt).toBeUndefined()
  })

  it("marks an unarchived stream as still archived when an archived ancestor seals it", async () => {
    spyOn(StreamRepository, "filterEffectivelyArchivedIds").mockResolvedValue(["stream_1"])
    const handlers = createHandlers({
      tryAccess: mock(() => Promise.resolve(fakeStream({ archivedAt: ARCHIVED_AT }))),
      setStreamArchived: mock(() => Promise.resolve(fakeStream({ archivedAt: null }))),
    } as unknown as StreamService)

    const { res, getBody } = createResponse()
    await handlers.unarchiveStream(userRequest(), res)

    expect(getBody()).toEqual({
      data: {
        id: "stream_1",
        type: "scratchpad",
        displayName: "Agent scratchpad",
        visibility: "private",
        memoryMode: "auto",
        createdAt: "2026-09-18T08:00:00.000Z",
        archived: true,
      },
    })
  })

  it("rejects with 403 without leaking existence when the key cannot see the stream", async () => {
    const setStreamArchived = mock(() => Promise.resolve(fakeStream()))
    const handlers = createHandlers({
      tryAccess: mock(() => Promise.resolve(null)),
      setStreamArchived,
    } as unknown as StreamService)

    await expect(handlers.archiveStream(userRequest(), createResponse().res)).rejects.toMatchObject({
      status: 403,
      code: "FORBIDDEN",
    })
    expect(setStreamArchived).not.toHaveBeenCalled()
  })
})
