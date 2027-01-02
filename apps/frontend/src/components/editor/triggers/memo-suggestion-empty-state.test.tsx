import { describe, it, expect, vi, afterEach } from "vitest"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { SuggestionProps } from "@tiptap/suggestion"
import type { Memo } from "@threahq/types"
import { api } from "@/api/client"
import { useMemoSuggestion } from "./use-memo-suggestion"

type MemoSuggestionConfig = ReturnType<typeof useMemoSuggestion>["suggestionConfig"]

function Harness({
  capture,
  anchorStreamId,
}: {
  capture: (cfg: MemoSuggestionConfig) => void
  anchorStreamId?: string
}) {
  const { suggestionConfig, renderMemoList } = useMemoSuggestion(anchorStreamId)
  capture(suggestionConfig)
  return <>{renderMemoList()}</>
}

function activateWith(cfg: MemoSuggestionConfig, query: string, items: Memo[], storage: Record<string, unknown> = {}) {
  const props = {
    editor: { storage: { memoSearch: storage } },
    items,
    query,
    clientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }),
    command: () => {},
  } as unknown as SuggestionProps<Memo>
  act(() => {
    cfg.render().onStart(props)
  })
}

function renderPicker(anchorStreamId?: string) {
  let cfg: MemoSuggestionConfig | null = null
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <Routes>
          <Route
            path="/w/:workspaceId/s/:streamId"
            element={
              <Harness
                anchorStreamId={anchorStreamId}
                capture={(c) => {
                  cfg = c
                }}
              />
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  return () => cfg!
}

afterEach(() => {
  vi.restoreAllMocks()
})

function makeMemo(overrides: Partial<Memo>): Memo {
  return { id: "memo_1", title: "Recent memo", knowledgeType: "decision", tags: [], ...overrides } as unknown as Memo
}

describe("/memos picker discoverability", () => {
  it("fetches and shows the first page of memos when /memos opens with no query typed", async () => {
    const postSpy = vi
      .spyOn(api, "post")
      .mockResolvedValue({ results: [{ memo: makeMemo({ title: "Recent memo" }) }] } as never)
    const getCfg = renderPicker()

    const items = (await getCfg().items({ query: "" })) as Memo[]

    expect(postSpy).toHaveBeenCalledWith("/api/workspaces/ws_1/memos/search", expect.objectContaining({ query: "" }))
    expect(items.map((m) => m.title)).toEqual(["Recent memo"])

    activateWith(getCfg(), "", items)
    await waitFor(() => expect(screen.getByText("Recent memo")).toBeInTheDocument())
  })

  it("marks the popup visible even with zero results so Escape dismisses it (not blur the editor)", async () => {
    vi.spyOn(api, "post").mockResolvedValue({ results: [] } as never)
    const getCfg = renderPicker()
    await getCfg().items({ query: "" })
    const storage: { popupVisible?: boolean } = {}
    activateWith(getCfg(), "", [], storage)
    expect(storage.popupVisible).toBe(true)
  })

  it("should send the composing stream as anchorStreamId when /memos searches", async () => {
    const postSpy = vi.spyOn(api, "post").mockResolvedValue({ results: [] } as never)
    const getCfg = renderPicker("stream_1")

    await getCfg().items({ query: "roadmap" })

    expect(postSpy.mock.calls).toEqual([
      ["/api/workspaces/ws_1/memos/search", { query: "roadmap", limit: 8, anchorStreamId: "stream_1" }],
    ])
  })
})
