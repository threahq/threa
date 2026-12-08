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

  it("has no edit affordances without the edit prop (read-only preview surfaces)", () => {
    renderDetail(<MemoDetailContent data={buildDetail()} workspaceId="ws_1" isLoading={false} />)
    expect(screen.queryByRole("button", { name: /edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /archive/i })).not.toBeInTheDocument()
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

  it("keeps Save disabled when nothing changed", async () => {
    const user = userEvent.setup()
    const controls = buildControls()
    renderDetail(<MemoDetailContent data={buildDetail()} workspaceId="ws_1" isLoading={false} edit={controls} />)

    await user.click(screen.getByRole("button", { name: /edit/i }))
    expect(screen.getByRole("button", { name: /save/i })).toBeDisabled()
    expect(controls.onSave).not.toHaveBeenCalled()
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

  it("copies the memo's resource URL and confirms in place with a checkmark (INV-63/21: no toast, same footprint)", async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } })

    renderDetail(<MemoDetailContent data={buildDetail()} workspaceId="ws_1" isLoading={false} />)

    // Accessible name is the visible label until it confirms — a superset on
    // copy keeps voice control / WCAG 2.5.3 intact.
    await user.click(screen.getByRole("button", { name: "Copy link" }))

    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0][0]).toContain("/w/ws_1/memory?memo=memo_1")
    // Same button, relabeled — the checkmark confirmation replaces the toast.
    await screen.findByRole("button", { name: "Copy link, copied" })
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

  it("falls back to a generic label when the persona is unresolvable", () => {
    const detail = buildDetail({ authoredByKind: "agent", sourceSessionId: "agsess_gone" })
    renderDetail(<MemoDetailContent data={detail} workspaceId="ws_1" isLoading={false} />)
    expect(screen.getByText("AI-captured")).toBeInTheDocument()
    expect(screen.getByText(/written by an AI agent from its own session work/i)).toBeInTheDocument()
  })

  it("shows no provenance flag on a pipeline-authored memo", () => {
    renderDetail(<MemoDetailContent data={buildDetail()} workspaceId="ws_1" isLoading={false} />)
    expect(screen.queryByText(/AI-captured|Captured by/)).not.toBeInTheDocument()
    expect(screen.queryByText(/written by .* session work/i)).not.toBeInTheDocument()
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

  it("shows one date when the sources share a day", () => {
    renderTimes({ earliestSourceAt: local(10, 1), latestSourceAt: local(10, 23) })
    expect(screen.getByText("Posted 2026-03-10")).toBeInTheDocument()
  })

  it("shows one date when only one end is known", () => {
    renderTimes({ earliestSourceAt: null, latestSourceAt: local(12, 12) })
    expect(screen.getByText("Posted 2026-03-12")).toBeInTheDocument()
  })

  it("omits the posted time when no source resolves, keeping the capture time", () => {
    renderTimes({ earliestSourceAt: null, latestSourceAt: null })
    expect(screen.queryByText(/^Posted/)).not.toBeInTheDocument()
    expect(screen.getByText(/^Captured/)).toBeInTheDocument()
  })
})

describe("MemoDetailContent action item owner and due date", () => {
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

  function renderMemo(overrides: Partial<MemoExplorerDetail["memo"]>) {
    renderDetail(<MemoDetailContent data={buildDetail(overrides)} workspaceId="ws_1" isLoading={false} />)
  }

  it("names the owner and the due date of an action item", () => {
    renderMemo({ knowledgeType: "action_item", ownerUserId: "usr_ada", dueAt: due })
    expect({
      owner: screen.getByText("Synthetic Ada").textContent,
      due: screen.getByText(/^Due\b/).textContent,
    }).toEqual({ owner: "Synthetic Ada", due: "Due Fri 23:59" })
  })

  it("marks a past due date overdue with its date, never a bare weekday", () => {
    renderMemo({ knowledgeType: "action_item", dueAt: new Date(2026, 2, 9, 17, 0).toISOString() })
    expect(screen.getByText(/^Overdue\b/).textContent).toBe("Overdue since Mar 9 17:00")
  })

  it("shows nothing extra for an action item with neither, or for another type that carries them", () => {
    renderMemo({ knowledgeType: "action_item" })
    renderMemo({ knowledgeType: "decision", ownerUserId: "usr_ada", dueAt: due })
    expect({ owner: screen.queryByText("Synthetic Ada"), due: screen.queryByText(/^Due\b/) }).toEqual({
      owner: null,
      due: null,
    })
  })
})
