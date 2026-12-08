import { describe, expect, it, mock, afterEach } from "bun:test"
import type { Request, Response } from "express"
import { SavedStatuses } from "@threahq/types"
import { createSavedMessagesHandlers } from "./handlers"
import { HttpError } from "../../lib/errors"

function fakeRes() {
  const res: Partial<Response> = {}
  res.json = mock((..._args: unknown[]) => res as Response)
  return res as Response
}

function fakeReq(overrides: Partial<Request> = {}): Request {
  return {
    user: { id: "usr_1" },
    workspaceId: "ws_1",
    params: {},
    body: {},
    query: {},
    ...overrides,
  } as unknown as Request
}

describe("createSavedMessagesHandlers.create", () => {
  afterEach(() => mock.restore())

  it("forwards a conversationId alongside the messageId to the save service", async () => {
    const save = mock(async (_params: any) => ({ id: "saved_01" }) as any)
    const handlers = createSavedMessagesHandlers({ savedMessagesService: { save } as any })
    const req = fakeReq({ body: { messageId: "msg_1", conversationId: "conv_1" } })

    await handlers.create(req, fakeRes())

    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]![0]).toMatchObject({ messageId: "msg_1", conversationId: "conv_1" })
  })
})

describe("createSavedMessagesHandlers.update", () => {
  afterEach(() => mock.restore())

  it("rejects PATCH containing both status and remindAt with 400", async () => {
    const updateReminder = mock(async () => ({}) as any)
    const updateStatus = mock(async () => ({}) as any)
    const handlers = createSavedMessagesHandlers({
      savedMessagesService: { updateReminder, updateStatus } as any,
    })

    const req = fakeReq({
      params: { savedId: "saved_01" } as any,
      body: { status: SavedStatuses.DONE, remindAt: "2026-04-16T13:00:00.000Z" },
    })

    await expect(handlers.update(req, fakeRes())).rejects.toBeInstanceOf(HttpError)
    expect(updateReminder).not.toHaveBeenCalled()
    expect(updateStatus).not.toHaveBeenCalled()
  })

  it("routes title/note PATCH to updateContent as one content group", async () => {
    let received: { title?: string; note?: string | null } | undefined
    const updateContent = mock(async (p: any) => {
      received = { title: p.title, note: p.note }
      return { id: "saved_01" } as any
    })
    const handlers = createSavedMessagesHandlers({
      savedMessagesService: { updateContent } as any,
    })
    const req = fakeReq({
      params: { savedId: "saved_01" } as any,
      body: { title: "Renamed", note: "more context" },
    })

    await handlers.update(req, fakeRes())

    expect(updateContent).toHaveBeenCalledTimes(1)
    expect(received).toEqual({ title: "Renamed", note: "more context" })
  })
})

describe("createSavedMessagesHandlers.create", () => {
  afterEach(() => mock.restore())

  it("rejects a body with neither messageId nor title", async () => {
    const handlers = createSavedMessagesHandlers({ savedMessagesService: {} as any })
    const req = fakeReq({ body: {} })
    await expect(handlers.create(req, fakeRes())).rejects.toBeInstanceOf(HttpError)
  })

  it("routes title-only bodies to createStandalone with trimmed title and null note", async () => {
    let received: { title: string; note: string | null } | undefined
    const createStandalone = mock(async (p: any) => {
      received = { title: p.title, note: p.note }
      return { id: "saved_01" } as any
    })
    const save = mock(async () => ({}) as any)
    const handlers = createSavedMessagesHandlers({ savedMessagesService: { createStandalone, save } as any })
    const req = fakeReq({ body: { title: "  Call the landlord  " } })

    await handlers.create(req, fakeRes())

    expect(save).not.toHaveBeenCalled()
    expect(createStandalone).toHaveBeenCalledTimes(1)
    expect(received).toEqual({ title: "Call the landlord", note: null })
  })
})
