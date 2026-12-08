import { beforeEach, describe, expect, it, vi } from "vitest"
import { createElement, type ReactNode } from "react"
import { act, renderHook } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { toast } from "sonner"
import { StreamTypes } from "@threahq/types"
import { spyOnExport } from "@/test"
import { ApiError } from "@/api/client"
import * as contextsModule from "@/contexts"
import * as docCanWrite from "@/components/docs/use-doc-can-write"
import * as canManageChannelsModule from "@/lib/use-can-manage-channels"
import * as streamsModule from "./use-streams"
import { useCreateDoc, useCreateTopLevelDoc } from "./use-create-doc"

const channel = {
  id: "stream_host",
  type: StreamTypes.CHANNEL,
  e2eEnabled: false,
  archivedAt: null,
}

let mutateAsync: ReturnType<typeof vi.fn>
let isPending: boolean
let openPanel: ReturnType<typeof vi.fn>
let rootWriteAccess: boolean | null

beforeEach(() => {
  vi.restoreAllMocks()
  isPending = false
  rootWriteAccess = true
  mutateAsync = vi.fn(async () => ({ id: "stream_doc" }))
  openPanel = vi.fn()
  // `spyOnExport` replaces the module getter, so the value IS the hook.
  spyOnExport(streamsModule, "useCreateStream").mockReturnValue((() => ({ mutateAsync, isPending })) as never)
  spyOnExport(contextsModule, "usePanel").mockReturnValue((() => ({ openPanel })) as never)
  spyOnExport(docCanWrite, "useRootWriteAccess").mockImplementation(
    () => ((_workspaceId: string, _streamId: string | null) => rootWriteAccess) as never
  )
})

describe("useCreateDoc", () => {
  it("creates the doc with exactly its type and host, then opens it beside the host", async () => {
    const { result } = renderHook(() => useCreateDoc("ws_1", channel))
    await act(() => result.current.run())

    expect(mutateAsync.mock.calls).toEqual([[{ type: "doc", parentStreamId: "stream_host" }]])
    expect(openPanel.mock.calls).toEqual([["stream_doc", { beside: "stream_host" }]])
  })

  it("creates nothing while an earlier create is still in flight", async () => {
    isPending = true
    const { result } = renderHook(() => useCreateDoc("ws_1", channel))
    await act(() => result.current.run())

    expect(mutateAsync).not.toHaveBeenCalled()
  })
})

describe("useCreateTopLevelDoc", () => {
  let canManageChannels: boolean

  beforeEach(() => {
    canManageChannels = true
    spyOnExport(canManageChannelsModule, "useCanManageChannels").mockReturnValue((() => canManageChannels) as never)
  })

  function renderTopLevel() {
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(
        MemoryRouter,
        { initialEntries: ["/w/ws_1"] },
        createElement(Routes, null, createElement(Route, { path: "*", element: children }))
      )
    return renderHook(() => ({ create: useCreateTopLevelDoc("ws_1"), path: useLocation().pathname }), { wrapper })
  }

  it("should create a doc with no host and go to it", async () => {
    const { result } = renderTopLevel()
    await act(() => result.current.create.run())

    expect({ calls: mutateAsync.mock.calls, path: result.current.path }).toEqual({
      calls: [[{ type: "doc" }]],
      path: "/w/ws_1/s/stream_doc",
    })
  })

  it("should toast a failed create and stay put", async () => {
    const toastError = vi.spyOn(toast, "error")
    mutateAsync.mockRejectedValueOnce(new ApiError(500, "INTERNAL_ERROR", "nope"))
    const { result } = renderTopLevel()
    await act(() => result.current.create.run())

    expect({ toasts: toastError.mock.calls, path: result.current.path }).toEqual({
      toasts: [["Couldn't create the doc. Please try again."]],
      path: "/w/ws_1",
    })
  })
})
