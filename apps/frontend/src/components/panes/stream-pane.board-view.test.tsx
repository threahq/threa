import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { StreamTypes, type StreamType } from "@threahq/types"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  SidebarProvider,
  PanelProvider,
  PaneScope,
  CoordinatedLoadingProvider,
  ServicesProvider,
  TraceProvider,
  PendingMessagesProvider,
  PreferencesProvider,
  MediaGalleryProvider,
} from "@/contexts"
import { AuthContext } from "@/auth/context"
import { SyncStatusContext, SyncStatusStore } from "@/sync/sync-status"
import { ReadCommitQueue, ReadCommitQueueContext } from "@/sync/read-commit-queue"
import { UserProfileProvider } from "@/components/user-profile"
import { StreamPanel } from "@/components/thread/stream-panel"
import { ComposeSlotsProvider } from "@/components/panes"
import { clearStreams, seedStream } from "@/test/workspace-rows"
import * as pointerModule from "@/hooks/use-pointer"
import * as elementWidthModule from "@/hooks/use-element-width"
import * as syncEngineModule from "@/sync/sync-engine"
import * as hooksModule from "@/hooks"
import { CallManagerProvider } from "@/components/call/call-manager-context"
import { CallLaunchProvider } from "@/components/call/call-launch-context"
import type { CallController } from "@/calls/call-manager"

const workspaceId = "ws_1"
const channelId = "stream_channel"
const scratchpadId = "stream_pad"
const dmId = "stream_dm"
const threadId = "stream_thread"

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.search}</output>
}

function boardParam() {
  return new URLSearchParams(screen.getByTestId("location").textContent ?? "").get("board")
}

let queue: ReadCommitQueue

const callManager = {
  startCall: vi.fn(async () => {}),
  leaveCall: vi.fn(async () => {}),
  setMuted: vi.fn(),
  setCameraOn: vi.fn(async () => {}),
  switchInputDevice: vi.fn(async () => {}),
  switchCameraDevice: vi.fn(async () => {}),
  flipCamera: vi.fn(async () => {}),
  setOutputDevice: vi.fn(async () => {}),
  getVideoStream: vi.fn(() => null),
  setCallTitle: vi.fn(),
} satisfies CallController

function renderPane(streamId: string, search = "") {
  const listByWorkspace = vi.fn(async () => ({ posts: [], nextCursor: null }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <AuthContext.Provider
      value={
        {
          user: { id: "workos_me", email: "me@example.com", name: "Me" },
          loading: false,
          error: null,
          login: () => {},
          logout: () => {},
          refetch: async () => {},
        } as never
      }
    >
      <SyncStatusContext.Provider value={new SyncStatusStore()}>
        <ReadCommitQueueContext.Provider value={queue}>
          <CallManagerProvider manager={callManager}>
            <CallLaunchProvider>
              <MemoryRouter initialEntries={[`/w/${workspaceId}/s/${streamId}${search}`]}>
                <QueryClientProvider client={queryClient}>
                  <ServicesProvider
                    services={{ conversations: { listByWorkspace, getBoardMessages: async () => [] } as never }}
                  >
                    <PendingMessagesProvider>
                      <PreferencesProvider workspaceId={workspaceId}>
                        <TraceProvider>
                          <TooltipProvider>
                            <UserProfileProvider>
                              <SidebarProvider>
                                <PanelProvider>
                                  <ComposeSlotsProvider>
                                    <MediaGalleryProvider>
                                      <CoordinatedLoadingProvider workspaceId={workspaceId} streamIds={[]}>
                                        <Routes>
                                          <Route
                                            path="/w/:workspaceId/s/:streamId"
                                            element={
                                              <PaneScope
                                                panelId={streamId}
                                                section={{ ids: [streamId], active: streamId }}
                                                splits={[]}
                                              >
                                                <StreamPanel workspaceId={workspaceId} />
                                              </PaneScope>
                                            }
                                          />
                                        </Routes>
                                        <LocationProbe />
                                      </CoordinatedLoadingProvider>
                                    </MediaGalleryProvider>
                                  </ComposeSlotsProvider>
                                </PanelProvider>
                              </SidebarProvider>
                            </UserProfileProvider>
                          </TooltipProvider>
                        </TraceProvider>
                      </PreferencesProvider>
                    </PendingMessagesProvider>
                  </ServicesProvider>
                </QueryClientProvider>
              </MemoryRouter>
            </CallLaunchProvider>
          </CallManagerProvider>
        </ReadCommitQueueContext.Provider>
      </SyncStatusContext.Provider>
    </AuthContext.Provider>
  )
  return { listByWorkspace }
}

async function seed(id: string, type: StreamType, slug: string) {
  await seedStream(workspaceId, id, { type, slug, displayName: slug, visibility: "private" })
}

function viewSwitch() {
  return screen.queryByRole("group", { name: "Stream view" })
}

beforeEach(async () => {
  queue = new ReadCommitQueue({ commitRef: { current: vi.fn().mockResolvedValue({ applied: true }) } })
  await clearStreams()
  await seed(channelId, StreamTypes.CHANNEL, "general")
  await seed(scratchpadId, StreamTypes.SCRATCHPAD, "notes")
  await seed(dmId, StreamTypes.DM, "dm")
  await seedStream(workspaceId, threadId, {
    type: StreamTypes.THREAD,
    slug: null,
    displayName: "A thread",
    visibility: "private",
    parentStreamId: channelId,
    rootStreamId: channelId,
  })
  vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(false)
  vi.spyOn(syncEngineModule, "useSyncEngine").mockReturnValue({
    joinStream: vi.fn(),
    leaveStream: vi.fn(),
    setBoardStreamIds: vi.fn(),
  } as never)
})

afterEach(() => {
  cleanup()
  queue.dispose()
  vi.restoreAllMocks()
})

describe("StreamPane Timeline | Board", () => {
  it("should switch the URL and the body when the desktop control is used", async () => {
    const user = userEvent.setup()
    const { listByWorkspace } = renderPane(channelId)
    const control = await waitFor(() => {
      const group = viewSwitch()
      if (!group) throw new Error("no view switch")
      return group
    })
    expect(within(control).getByRole("link", { name: "Timeline" })).toHaveAttribute("aria-current", "true")

    await user.click(within(control).getByRole("link", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect({
      board: boardParam(),
      timeline: screen.queryByTestId("stream-timeline"),
      scope: (listByWorkspace.mock.calls.at(-1) as unknown[] | undefined)?.[1],
    }).toMatchObject({ board: channelId, timeline: null, scope: { streams: [channelId] } })

    await user.click(within(viewSwitch()!).getByRole("link", { name: "Timeline" }))

    expect(await screen.findByTestId("stream-timeline")).toBeInTheDocument()
    expect({ board: boardParam(), feed: screen.queryByText("No conversations yet") }).toEqual({
      board: null,
      feed: null,
    })
  })

  it("should offer the switch in the actions menu when the pane is too narrow", async () => {
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(300)
    const user = userEvent.setup()
    renderPane(channelId)
    await screen.findByRole("heading", { name: "#general" })
    expect(viewSwitch()).toBeNull()

    await user.click(screen.getByRole("button", { name: "Stream actions" }))
    const menu = await screen.findByRole("menu")
    expect({
      timeline: within(menu).getByRole("menuitemradio", { name: "Timeline" }).getAttribute("aria-checked"),
      board: within(menu).getByRole("menuitemradio", { name: "Board" }).getAttribute("aria-checked"),
    }).toEqual({ timeline: "true", board: "false" })

    await user.click(within(menu).getByRole("menuitemradio", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect(boardParam()).toBe(channelId)
  })

  it("should offer the switch in the mobile title sheet and tag the title in Board view", async () => {
    vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    const user = userEvent.setup()
    renderPane(channelId)

    await user.click(await screen.findByRole("button", { name: /stream details and actions/ }))
    const sheet = await screen.findByRole("dialog")

    fireEvent.click(
      within(within(sheet).getByRole("group", { name: "Stream view" })).getByRole("link", { name: "Board" })
    )

    await waitFor(() => expect(boardParam()).toBe(channelId))
    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /stream details and actions/, hidden: true })).toHaveAccessibleName(
      "#general, Board — stream details and actions"
    )
  })

  it("should show the Timeline when a deep link targets a stream shown as Board", async () => {
    renderPane(channelId, `?board=${channelId}&m=msg_1`)
    await screen.findByRole("heading", { name: "#general" })
    await act(async () => {})

    expect({
      board: boardParam(),
      timeline: screen.queryByTestId("stream-timeline") !== null,
      feed: screen.queryByText("No conversations yet"),
    }).toEqual({ board: null, timeline: true, feed: null })
  })

  it("should offer the switch on a DM and scope its Board view to that DM", async () => {
    const user = userEvent.setup()
    const { listByWorkspace } = renderPane(dmId)
    const control = await waitFor(() => {
      const group = viewSwitch()
      if (!group) throw new Error("no view switch")
      return group
    })

    await user.click(within(control).getByRole("link", { name: "Board" }))

    expect(await screen.findByText("No conversations yet")).toBeInTheDocument()
    expect({
      board: boardParam(),
      scope: (listByWorkspace.mock.calls.at(-1) as unknown[] | undefined)?.[1],
    }).toMatchObject({ board: dmId, scope: { streams: [dmId] } })
  })

  it.each([
    ["scratchpad", scratchpadId],
    ["thread", threadId],
  ])("should show the Timeline without a switch when the URL names a %s as Board", async (_kind, streamId) => {
    renderPane(streamId, `?board=${streamId}`)

    expect(await screen.findByTestId("stream-timeline")).toBeInTheDocument()
    expect({ control: viewSwitch(), feed: screen.queryByText("No conversations yet") }).toEqual({
      control: null,
      feed: null,
    })
  })

  it("should tell the sender the message went to the timeline when they send from Board view", async () => {
    const sendMessage = vi.fn(async () => ({}))
    const content = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hello from the board" }] }],
    }
    const realStreamOrDraft = hooksModule.useStreamOrDraft
    vi.spyOn(hooksModule, "useStreamOrDraft").mockImplementation((...args) => ({
      ...realStreamOrDraft(...args),
      sendMessage,
    }))
    const realDraftComposer = hooksModule.useDraftComposer
    vi.spyOn(hooksModule, "useDraftComposer").mockImplementation((...args) => ({
      ...realDraftComposer(...args),
      content,
      canSend: true,
      isSendable: true,
    }))
    const user = userEvent.setup()
    renderPane(channelId, `?board=${channelId}`)
    await screen.findByText("No conversations yet")

    await user.click(await screen.findByRole("button", { name: /^send/i }))

    const notice = (await screen.findByText("Sent to the timeline")).closest<HTMLElement>('[role="status"]')!
    expect({ sent: sendMessage.mock.calls.length, text: notice.textContent }).toEqual({
      sent: 1,
      text: "Sent to the timelineView in Timeline",
    })

    await user.click(within(notice).getByRole("link", { name: "View in Timeline" }))

    expect(await screen.findByTestId("stream-timeline")).toBeInTheDocument()
    expect(boardParam()).toBeNull()
  })

  it("should not offer the switch on a scratchpad", async () => {
    vi.spyOn(pointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
    const user = userEvent.setup()
    renderPane(scratchpadId)

    await user.click(await screen.findByRole("button", { name: /stream details and actions/ }))
    const sheet = await screen.findByRole("dialog")

    expect(within(sheet).queryByRole("group", { name: "Stream view" })).toBeNull()
  })
})
