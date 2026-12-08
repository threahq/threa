import { describe, test, expect, mock, beforeEach } from "bun:test"
import { createBoardViewHandlers } from "./handlers"

function mockReq(overrides: Record<string, unknown> = {}) {
  return { user: { id: "usr_1" }, workspaceId: "ws_1", params: {}, query: {}, body: {}, ...overrides } as never
}

function mockRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(data: unknown) {
      res.body = data
      return res
    },
  }
  return res as never
}

describe("Board view handlers", () => {
  const mockList = mock(() => Promise.resolve([] as unknown[]))
  const mockCreate = mock(() => Promise.resolve({ id: "boardview_1" } as Record<string, unknown>))
  const mockUpdate = mock(() => Promise.resolve({ id: "boardview_1" } as Record<string, unknown>))
  const mockDelete = mock(() => Promise.resolve())

  const handlers = createBoardViewHandlers({
    boardViewService: { list: mockList, create: mockCreate, update: mockUpdate, delete: mockDelete } as never,
  })

  beforeEach(() => {
    mockList.mockReset()
    mockCreate.mockReset()
    mockUpdate.mockReset()
    mockDelete.mockReset()
    mockList.mockResolvedValue([])
    mockCreate.mockResolvedValue({ id: "boardview_1", name: "My view" })
    mockUpdate.mockResolvedValue({ id: "boardview_1", name: "Renamed" })
  })

  test("create validates the body and delegates with owner ids, 201", async () => {
    const res = mockRes()
    await handlers.create(
      mockReq({ body: { name: "Design work", baseLens: "mine", scopeStreamIds: ["stream_1"] } }),
      res
    )
    expect(mockCreate).toHaveBeenCalledWith({
      workspaceId: "ws_1",
      userId: "usr_1",
      name: "Design work",
      baseLens: "mine",
      scopeStreamIds: ["stream_1"],
      scopeStreamTypes: [],
      scopeLabelIds: [],
      excludeStreamIds: [],
      excludeStreamTypes: [],
      excludeLabelIds: [],
    })
    expect((res as unknown as { statusCode: number }).statusCode).toBe(201)
  })

  test("create rejects a non-root-grain exclude type with a 400", async () => {
    await expect(
      handlers.create(mockReq({ body: { name: "x", baseLens: "all", excludeStreamTypes: ["thread"] } }), mockRes())
    ).rejects.toMatchObject({ status: 400 })
  })

  test("create degrades a retired lens to `all` instead of rejecting", async () => {
    // An SW-cached bundle still saves `decisions`; a saved view, not a 400.
    await handlers.create(mockReq({ body: { name: "x", baseLens: "decisions" } }), mockRes())
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ baseLens: "all" }))
  })

  test("update rejects an empty body with a 400", async () => {
    await expect(
      handlers.update(mockReq({ params: { boardViewId: "boardview_1" }, body: {} }), mockRes())
    ).rejects.toMatchObject({ status: 400 })
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})
