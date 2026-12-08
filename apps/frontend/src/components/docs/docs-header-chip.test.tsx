import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import * as contextsModule from "@/contexts"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { DocsHeaderChip, useHostedDocs } from "./docs-header-chip"

const WORKSPACE_ID = "ws_1"
const HOST_ID = "stream_host"
const NOW = new Date("2026-10-26T12:00:00.000Z")

function minutesAgo(minutes: number): string {
  return new Date(NOW.getTime() - minutes * 60_000).toISOString()
}

function doc(id: string, createdAt: string, overrides: Partial<workspaceStoreModule.CachedStream> = {}) {
  return {
    id,
    type: "doc",
    parentStreamId: HOST_ID,
    slug: null,
    displayName: null,
    createdAt,
    archivedAt: null,
    ...overrides,
  } as workspaceStoreModule.CachedStream
}

describe("DocsHeaderChip", () => {
  let streams: workspaceStoreModule.CachedStream[]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(NOW)
    streams = []
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamsSelect").mockImplementation((_workspaceId, select) =>
      select(streams)
    )
    vi.spyOn(contextsModule, "usePanel").mockReturnValue({
      getPanelUrl: (panelId: string) => `/panel/${panelId}`,
      layout: { columns: [] },
      markCurrentPane: vi.fn(),
    } as unknown as ReturnType<typeof contextsModule.usePanel>)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function openMenuItems() {
    await userEvent.click(screen.getByRole("button", { name: /docs?$/ }))
    return within(await screen.findByRole("menu"))
      .getAllByRole("menuitem")
      .map((link) => ({
        href: link.getAttribute("href"),
        text: [...link.querySelectorAll("span")].map((span) => span.textContent),
      }))
  }

  // The pane's wiring: the chip mounts only while the host has docs.
  function HostHeader() {
    const docs = useHostedDocs(WORKSPACE_ID, HOST_ID)
    return docs.length > 0 ? <DocsHeaderChip workspaceId={WORKSPACE_ID} hostId={HOST_ID} docs={docs} /> : null
  }

  function mount() {
    return render(
      <MemoryRouter>
        <HostHeader />
      </MemoryRouter>
    )
  }

  it("should list the host's live docs newest first, then all its docs on the docs page, when opened", async () => {
    streams = [
      doc("stream_older", minutesAgo(30)),
      doc("stream_newer", minutesAgo(5)),
      doc("stream_archived", minutesAgo(1), { archivedAt: minutesAgo(0) }),
      { ...doc("stream_channel", minutesAgo(1)), type: "channel" } as workspaceStoreModule.CachedStream,
    ]
    mount()

    const triggerText = screen.getByRole("button", { name: "2 docs" }).textContent

    expect({ triggerText, items: await openMenuItems() }).toEqual({
      triggerText: "2",
      items: [
        { href: "/panel/stream_newer", text: ["Untitled", "5m ago"] },
        { href: "/panel/stream_older", text: ["Untitled", "30m ago"] },
        { href: `/w/${WORKSPACE_ID}/docs?host=${HOST_ID}`, text: [] },
      ],
    })
  })
})
