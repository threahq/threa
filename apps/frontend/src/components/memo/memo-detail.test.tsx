import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, userEvent, waitFor, spyOnExport } from "@/test"
import * as relativeTimeModule from "@/components/relative-time"
import * as contextsModule from "@/contexts"
import * as hooks from "@/hooks"
import { MemoDetailContent, type MemoEditControls } from "./memo-detail"
import type { MemoExplorerDetail } from "@/api"

function buildDetail(overrides: Partial<MemoExplorerDetail["memo"]> = {}): MemoExplorerDetail {
  return {
    memo: {
      id: "memo_1",
      workspaceId: "ws_1",
      memoType: "message",
      sourceMessageId: "msg_1",
      sourceConversationId: null,
      title: "Launch decision",
      abstract: "Approved launch plan",
      keyPoints: ["ship on Friday"],
      sourceMessageIds: [],
      participantIds: [],
      knowledgeType: "decision",
      tags: ["launch"],
      parentMemoId: null,
      status: "active",
      version: 1,
      revisionReason: null,
      authoredByKind: "pipeline",
      sourceSessionId: null,
      scope: "workspace",
      scopeUserId: null,
      originWorkspaceId: null,
      ownerUserId: null,
      dueAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archivedAt: null,
      earliestSourceAt: "2025-12-31T09:00:00.000Z",
      latestSourceAt: "2025-12-31T09:30:00.000Z",
      ...overrides,
    },
    distance: 0,
    sourceStream: null,
    rootStream: null,
    sourceMessages: [],
    successorMemoId: null,
    capturedByPersonaName: null,
  }
}

function buildControls(overrides: Partial<MemoEditControls> = {}): MemoEditControls {
  return {
    onSave: vi.fn().mockResolvedValue(undefined),
    onArchive: vi.fn().mockResolvedValue(undefined),
    onUnarchive: vi.fn().mockResolvedValue(undefined),
    isMutating: false,
    ...overrides,
  }
}

beforeEach(() => {
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: undefined } as never)
})

function renderDetail(ui: React.ReactElement) {
  return render(<MemoryRouter>{ui}</MemoryRouter>)
}

describe("MemoDetailContent edit controls (roadmap 6.1)", () => {
  beforeEach(() => {
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  it("saves edited fields through onSave", async () => {
    const user = userEvent.setup()
    const controls = buildControls()
    renderDetail(<MemoDetailContent data={buildDetail()} workspaceId="ws_1" isLoading={false} edit={controls} />)

    await user.click(screen.getByRole("button", { name: /edit/i }))

    const titleInput = screen.getByDisplayValue("Launch decision")
    await user.clear(titleInput)
    await user.type(titleInput, "Launch decision v2")
    await user.click(screen.getByRole("button", { name: /save/i }))

    // Only the changed field is sent — untouched fields are omitted so they
    // aren't re-embedded/overwritten.
    await waitFor(() => expect(controls.onSave).toHaveBeenCalledTimes(1))
    expect(controls.onSave).toHaveBeenCalledWith({ title: "Launch decision v2" })
  })

  it("archives an active memo and offers Restore on an archived one", async () => {
    const user = userEvent.setup()
    const controls = buildControls()
    const { rerender } = renderDetail(
      <MemoDetailContent data={buildDetail()} workspaceId="ws_1" isLoading={false} edit={controls} />
    )

    await user.click(screen.getByRole("button", { name: /^archive$/i }))
    expect(controls.onArchive).toHaveBeenCalledTimes(1)

    rerender(
      <MemoryRouter>
        <MemoDetailContent
          data={buildDetail({ status: "archived" })}
          workspaceId="ws_1"
          isLoading={false}
          edit={controls}
        />
      </MemoryRouter>
    )

    expect(screen.queryByRole("button", { name: /^archive$/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /restore/i }))
    expect(controls.onUnarchive).toHaveBeenCalledTimes(1)
  })

  it("offers neither Archive nor Restore on a superseded memo (can't resurrect it)", () => {
    const controls = buildControls()
    renderDetail(
      <MemoDetailContent
        data={buildDetail({ status: "superseded" })}
        workspaceId="ws_1"
        isLoading={false}
        edit={controls}
      />
    )
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /restore/i })).not.toBeInTheDocument()
  })

  it("links a superseded memo to its successor", () => {
    const detail = { ...buildDetail({ status: "superseded" }), successorMemoId: "memo_2" }
    renderDetail(<MemoDetailContent data={detail} workspaceId="ws_1" isLoading={false} />)
    const link = screen.getByRole("link", { name: /replaced by a newer memo/i })
    expect(link).toHaveAttribute("href", expect.stringContaining("memo=memo_2"))
  })
})

describe("MemoDetailContent agent provenance (roadmap 6.6)", () => {
  beforeEach(() => {
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  it("flags an agent-authored memo with the capturing persona's name", () => {
    const detail = {
      ...buildDetail({ authoredByKind: "agent", sourceSessionId: "agsess_1" }),
      capturedByPersonaName: "Ariadne",
    }
    renderDetail(<MemoDetailContent data={detail} workspaceId="ws_1" isLoading={false} />)
    expect(screen.getByText("Captured by Ariadne")).toBeInTheDocument()
    expect(screen.getByText(/written by Ariadne from its own session work/i)).toBeInTheDocument()
  })
})

describe("MemoDetailContent — user scope (roadmap 6.4)", () => {
  beforeEach(() => {
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  it("badges a user-scoped memo as 'About you' and offers Delete with a confirm", async () => {
    const user = userEvent.setup()
    const controls = buildControls({ onDelete: vi.fn().mockResolvedValue(undefined) })
    renderDetail(
      <MemoDetailContent
        data={buildDetail({ scope: "user", scopeUserId: "usr_owner" })}
        workspaceId="ws_1"
        isLoading={false}
        edit={controls}
      />
    )

    expect(screen.getByText(/about you/i)).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /delete/i }))
    // Destructive + irreversible, so it confirms before deleting.
    await user.click(screen.getByRole("button", { name: /^delete$/i }))
    await waitFor(() => expect(controls.onDelete).toHaveBeenCalledTimes(1))
  })

  it("should leave edit mode and close the delete confirm when the memo changes", async () => {
    const user = userEvent.setup()
    const controls = buildControls({ onDelete: vi.fn().mockResolvedValue(undefined) })
    const memo = (id: string, title: string) => (
      <MemoryRouter>
        <MemoDetailContent
          data={buildDetail({ id, title, scope: "user", scopeUserId: "usr_owner" })}
          workspaceId="ws_1"
          isLoading={false}
          edit={controls}
        />
      </MemoryRouter>
    )
    const { rerender } = render(memo("memo_1", "Launch decision"))
    await user.click(screen.getByRole("button", { name: /edit/i }))
    rerender(memo("memo_2", "Pricing decision"))
    const afterEdit = screen.queryByRole("button", { name: /save/i })
    await user.click(screen.getByRole("button", { name: /delete/i }))
    rerender(memo("memo_3", "Hiring decision"))

    expect({ afterEdit, confirm: screen.queryByText("Delete this memo?") }).toEqual({ afterEdit: null, confirm: null })
  })

  it("offers no Delete on a workspace-scoped memo (archive is the path there)", () => {
    const controls = buildControls({ onDelete: vi.fn() })
    renderDetail(
      <MemoDetailContent
        data={buildDetail({ scope: "workspace", scopeUserId: null })}
        workspaceId="ws_1"
        isLoading={false}
        edit={controls}
      />
    )
    expect(screen.queryByText(/about you/i)).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument()
  })
})

describe("MemoDetailContent times", () => {
  const local = (day: number, hour: number) => new Date(2026, 2, day, hour).toISOString()

  function renderTimes(overrides: Partial<MemoExplorerDetail["memo"]>) {
    renderDetail(<MemoDetailContent data={buildDetail(overrides)} workspaceId="ws_1" isLoading={false} />)
  }

  it("shows a range when the sources span days", () => {
    renderTimes({ earliestSourceAt: local(10, 12), latestSourceAt: local(12, 12) })
    expect(screen.getByText("Posted 2026-03-10 – 2026-03-12")).toBeInTheDocument()
  })
})

describe("MemoDetailContent action item owner and due date", () => {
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

  function renderMemo(overrides: Partial<MemoExplorerDetail["memo"]>) {
    renderDetail(<MemoDetailContent data={buildDetail(overrides)} workspaceId="ws_1" isLoading={false} />)
  }

  it("marks a past due date overdue with its date, never a bare weekday", () => {
    renderMemo({ knowledgeType: "action_item", dueAt: new Date(2026, 2, 9, 17, 0).toISOString() })
    expect(screen.getByText(/^Overdue\b/).textContent).toBe("Overdue since Mar 9 17:00")
  })
})
