import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { SettingsProvider } from "@/contexts"
import * as useMobileModule from "@/hooks/use-mobile"
import { StreamTypes, WORKSPACE_PERMISSION_SCOPES, type Stream, type StreamBootstrap } from "@threahq/types"
import * as hooksModule from "@/hooks"
import { streamKeys } from "@/hooks"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as generalTabModule from "./general-tab"
import * as companionTabModule from "./companion-tab"
import * as membersTabModule from "./members-tab"
import * as connectTabModule from "./connect-tab"
import * as useCurrentWorkspaceUserIdModule from "@/hooks/use-current-workspace-user-id"

const useWorkspaceStreamsMock = vi.fn()
const useWorkspaceStreamMembershipsMock = vi.fn()

function LocationProbe() {
  return (
    <>
      <output data-testid="location">{useLocation().search}</output>
      <Link to="?stream-settings=connect&sid=stream_design">Reopen connect</Link>
    </>
  )
}

function windowAt(search: string, queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/w/ws_1/s/stream_dm${search}`]}>
        <Routes>
          <Route
            path="/w/:workspaceId/*"
            element={
              <SettingsProvider>
                <SettingsDialog />
                <LocationProbe />
              </SettingsProvider>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

/** The window's nav: the stream's pages are its last group. */
function pages() {
  return screen.getByRole("list", { name: /^This stream/ })
}

function pageLinks(): string[] {
  return within(pages())
    .getAllByRole("link")
    .map((link) => link.textContent ?? "")
}

function seedBootstrap(queryClient: QueryClient, stream: Stream) {
  queryClient.setQueryData(streamKeys.bootstrap("ws_1", stream.id), {
    ...queryClient.getQueryData<StreamBootstrap>(streamKeys.bootstrap("ws_1", "stream_dm")),
    stream,
  })
}

function makeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: "stream_dm",
    workspaceId: "ws_1",
    type: StreamTypes.DM,
    displayName: "Direct chat",
    slug: null,
    description: null,
    visibility: "private",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: "2026-04-07T00:00:00.000Z",
    updatedAt: "2026-04-07T00:00:00.000Z",
    archivedAt: null,
    ...overrides,
  }
}

describe("a stream's pages in the settings window", () => {
  let queryClient: QueryClient

  beforeEach(() => {
    vi.restoreAllMocks()
    useWorkspaceStreamsMock.mockReset()
    useWorkspaceStreamMembershipsMock.mockReset()

    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    })

    const stream = makeStream()
    const bootstrap: StreamBootstrap = {
      stream,
      events: [],
      members: [],
      botMemberIds: [],
      connectedWorkspaces: [],
      membership: null,
      latestSequence: "0",
      hasOlderEvents: false,
      syncMode: "replace",
      unreadCount: 0,
      mentionCount: 0,
      activityCount: 0,
    }

    queryClient.setQueryData(streamKeys.bootstrap("ws_1", "stream_dm"), bootstrap)

    useWorkspaceStreamsMock.mockReturnValue([])
    useWorkspaceStreamMembershipsMock.mockReturnValue([
      {
        streamId: "stream_dm",
        memberId: "user_1",
        notificationLevel: "activity",
      },
    ])

    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockImplementation(((...args: unknown[]) =>
      useWorkspaceStreamsMock(...args)) as unknown as typeof workspaceStoreModule.useWorkspaceStreams)
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreamMemberships").mockImplementation(((...args: unknown[]) =>
      useWorkspaceStreamMembershipsMock(
        ...args
      )) as unknown as typeof workspaceStoreModule.useWorkspaceStreamMemberships)

    vi.spyOn(generalTabModule, "GeneralTab").mockImplementation((() => (
      <div>General panel</div>
    )) as unknown as typeof generalTabModule.GeneralTab)
    vi.spyOn(companionTabModule, "CompanionTab").mockImplementation((() => (
      <div>Agent panel</div>
    )) as unknown as typeof companionTabModule.CompanionTab)
    vi.spyOn(membersTabModule, "MembersTab").mockImplementation((() => (
      <div>Members panel</div>
    )) as unknown as typeof membersTabModule.MembersTab)
    vi.spyOn(useCurrentWorkspaceUserIdModule, "useCurrentWorkspaceUserId").mockReturnValue("user_1")
    vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(false)
    vi.spyOn(useWorkspacesModule, "useViewerPermissions").mockReturnValue([])
    vi.spyOn(useWorkspacesModule, "useCurrentWorkspaceUser").mockReturnValue(null)
  })

  it("shows the stream's pages as a third group beside yours and the workspace's, with the open one current", async () => {
    render(windowAt("?stream-settings=general&sid=stream_dm", queryClient))

    const nav = await screen.findByRole("navigation", { name: "Settings pages" })
    expect(within(nav).getByRole("list", { name: "You" })).toBeInTheDocument()
    expect(within(nav).getByRole("list", { name: "Workspace" })).toBeInTheDocument()
    expect(pageLinks()).toEqual(["General", "Agent", "Stream members"])
    expect(within(pages()).getByRole("link", { name: "General" })).toHaveAttribute("aria-current", "page")
    expect(screen.getByRole("heading", { name: "General", level: 2 })).toBeInTheDocument()
    expect(screen.getByText("This stream · Direct chat", { selector: "p" })).toBeInTheDocument()
    expect(screen.getByText("General panel")).toBeVisible()
  })

  it("switches pages through the URL from the page links", async () => {
    render(windowAt("?stream-settings=general&sid=stream_dm", queryClient))

    await userEvent.click(await within(pages()).findByRole("link", { name: "Agent" }))

    expect(screen.getByTestId("location").textContent).toBe("?stream-settings=companion&sid=stream_dm")
    expect(screen.getByText("Agent panel")).toBeVisible()
    expect(within(pages()).getByRole("link", { name: "Agent" })).toHaveAttribute("aria-current", "page")
  })

  it("lands on the setting a link names", async () => {
    vi.spyOn(generalTabModule, "GeneralTab").mockImplementation((() => (
      <div id="setting-stream-memory" tabIndex={-1}>
        Memory row
      </div>
    )) as unknown as typeof generalTabModule.GeneralTab)

    render(windowAt("?stream-settings=general&sid=stream_dm&setting=stream-memory", queryClient))

    const row = await screen.findByText("Memory row")
    await waitFor(() => expect(row).toHaveFocus())
    expect(row).toHaveAttribute("data-highlighted", "true")
  })

  it("opens for an archived stream with no membership row (the only unarchive affordance)", async () => {
    // Memberships aren't bootstrapped for archived streams, so after a reload
    // the archived row exists in the stream cache but no membership does. The
    // dialog must still open — gating the viewer id on the membership row left
    // it stuck on the loading state, with no other way to unarchive.
    seedBootstrap(
      queryClient,
      makeStream({
        id: "stream_archived",
        type: StreamTypes.CHANNEL,
        displayName: "Old Channel",
        slug: "old-channel",
        archivedAt: "2026-03-01T00:00:00.000Z",
      })
    )
    useWorkspaceStreamMembershipsMock.mockReturnValue([])

    render(windowAt("?stream-settings=general&sid=stream_archived", queryClient))

    expect(await screen.findByText("General panel")).toBeVisible()
  })

  it("should keep a created invite link across page switches and drop it once the window closes", async () => {
    seedBootstrap(
      queryClient,
      makeStream({ id: "stream_design", type: StreamTypes.CHANNEL, displayName: null, slug: "design" })
    )
    vi.spyOn(hooksModule, "useFeatureFlag").mockReturnValue("on" as never)
    vi.spyOn(useWorkspacesModule, "useViewerPermissions").mockReturnValue([WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN])
    let createLink!: () => void
    vi.spyOn(connectTabModule, "ConnectTab").mockImplementation((({
      inviteLinks,
      onInviteLinkCreated,
    }: Parameters<typeof connectTabModule.ConnectTab>[0]) => {
      createLink = () => onInviteLinkCreated("strconn_1", "https://app.example/connections/tok")
      return <div>{inviteLinks.get("strconn_1") ?? "No link"}</div>
    }) as unknown as typeof connectTabModule.ConnectTab)

    render(windowAt("?stream-settings=connect&sid=stream_design", queryClient))
    await screen.findByText("No link")
    act(() => createLink())
    await userEvent.click(within(pages()).getByRole("link", { name: "General" }))
    await userEvent.click(within(pages()).getByRole("link", { name: "Sharing" }))
    const afterPageSwitch = screen.getByText(/connections\/tok|No link/).textContent
    await userEvent.click(screen.getByRole("button", { name: "Close settings" }))
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(""))
    await userEvent.click(screen.getByRole("link", { name: "Reopen connect" }))

    expect({ afterPageSwitch, afterReopen: (await screen.findByText(/connections\/tok|No link/)).textContent }).toEqual(
      {
        afterPageSwitch: "https://app.example/connections/tok",
        afterReopen: "No link",
      }
    )
  })
})
