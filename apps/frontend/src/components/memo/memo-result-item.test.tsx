import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, spyOnExport } from "@/test"
import { createMockMemoResult } from "@/test/fixtures/search"
import * as relativeTimeModule from "@/components/relative-time"
import * as contextsModule from "@/contexts"
import * as hooks from "@/hooks"
import { MemoResultItem } from "./memo-result-item"

function renderItem(memo: Parameters<typeof createMockMemoResult>[0]) {
  return render(
    <MemoryRouter>
      <MemoResultItem result={createMockMemoResult(memo)} isActive={false} href="/w/ws_1/memory?memo=memo_1" />
    </MemoryRouter>
  )
}

describe("MemoResultItem time", () => {
  beforeEach(() => {
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((({ date }: { date: string }) => (
      <span data-testid="memo-time">{date}</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  it("shows when the newest source was posted, not when the memo was revised", () => {
    renderItem({
      latestSourceAt: "2026-03-12T12:00:00.000Z",
      updatedAt: "2026-04-01T00:00:00.000Z",
    })
    expect(screen.getByTestId("memo-time")).toHaveTextContent("2026-03-12T12:00:00.000Z")
  })

  it("shows no time when no source resolves", () => {
    renderItem({ latestSourceAt: null })
    expect(screen.queryByTestId("memo-time")).not.toBeInTheDocument()
  })
})

describe("MemoResultItem action item owner and due date", () => {
  const due = new Date(2026, 2, 13, 23, 59, 59).toISOString()

  afterEach(() => {
    vi.useRealTimers()
  })

  beforeEach(() => {
    // Earlier blocks stub RelativeTime; this one asserts the real due-date text.
    vi.restoreAllMocks()
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 2, 10, 9, 0) })
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: undefined } as never)
    vi.spyOn(hooks, "useActors").mockReturnValue({
      getActorName: (id: string) => (id === "usr_ada" ? "Synthetic Ada" : "Unknown"),
    } as unknown as ReturnType<typeof hooks.useActors>)
  })

  it("names the owner and the due date of an action item", () => {
    renderItem({ knowledgeType: "action_item", ownerUserId: "usr_ada", dueAt: due })
    expect({
      owner: screen.getByText("Synthetic Ada").textContent,
      due: screen.getByText(/^Due\b/).textContent,
    }).toEqual({ owner: "Synthetic Ada", due: "Due March 13 23:59" })
  })

  it("shows nothing extra for an action item with neither, or for another type that carries them", () => {
    renderItem({ knowledgeType: "action_item" })
    renderItem({ knowledgeType: "decision", ownerUserId: "usr_ada", dueAt: due })
    expect({ owner: screen.queryByText("Synthetic Ada"), due: screen.queryByText(/^Due\b/) }).toEqual({
      owner: null,
      due: null,
    })
  })
})
