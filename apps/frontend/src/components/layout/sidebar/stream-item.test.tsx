import { act, type ReactNode } from "react"
import { describe, expect, it, beforeEach, afterEach, vi } from "vitest"
import { MemoryRouter, useLocation } from "react-router-dom"
import { fireEvent, render, screen, spyOnExport } from "@/test"
import { renderHook } from "@testing-library/react"
import { StreamTypes, Visibilities, type ActiveAgentSession } from "@threahq/types"
import { ChannelIcon } from "@/components/icons"
import { StreamItem, StreamItemAvatar } from "./stream-item"
import { SidebarRowOpenersProvider } from "./sidebar-row-openers"
import type { StreamItemData } from "./types"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as inputModeModule from "@/hooks/use-input-mode"
import type { InputMode } from "@/hooks/use-input-mode"
import * as touchCapableModule from "@/hooks/use-touch-capable"
import * as relativeTimeModule from "@/components/relative-time"
import * as drawerModule from "@/components/ui/drawer"
import * as streamSettingsModule from "@/components/stream-settings/use-stream-settings"
import * as agentActivityModule from "@/stores/agent-activity-store"
import {
  holdSidebarThreads,
  resetSidebarHeldThreadsStore,
  useHeldSidebarThreads,
} from "@/stores/sidebar-held-threads-store"

const collapseOnMobile = vi.fn()
const openStreamSettings = vi.fn()
const registerOpenMenu = vi.fn(() => () => {})

const touchState = {
  inputMode: "touch" as InputMode,
  touchCapable: true,
}

function LocationSearchEcho() {
  const location = useLocation()
  return (
    <>
      <div data-testid="location-search">{location.search}</div>
      <div data-testid="location-pathname">{location.pathname}</div>
    </>
  )
}

function renderWithRouter(ui: React.ReactElement) {
  return render(
    <MemoryRouter>
      <SidebarRowOpenersProvider>{ui}</SidebarRowOpenersProvider>
      <LocationSearchEcho />
    </MemoryRouter>
  )
}

function createStream(overrides: Partial<StreamItemData> = {}): StreamItemData {
  return {
    id: "stream_general",
    workspaceId: "workspace_1",
    type: StreamTypes.CHANNEL,
    displayName: "General",
    slug: "general",
    description: null,
    visibility: Visibilities.PUBLIC,
    parentStreamId: null,
    rootStreamId: null,
    treeRootId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: "2026-03-03T09:00:00Z",
    updatedAt: "2026-03-03T09:00:00Z",
    archivedAt: null,
    urgency: "activity",
    section: "recent",
    lastMessagePreview: {
      authorId: "user_1",
      authorType: "persona",
      content: "Latest update from the stream",
      createdAt: "2026-03-03T10:00:00Z",
    },
    ...overrides,
  }
}

describe("StreamItem", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.useFakeTimers()
    collapseOnMobile.mockReset()
    openStreamSettings.mockReset()
    registerOpenMenu.mockClear()
    touchState.inputMode = "touch"
    touchState.touchCapable = true

    vi.spyOn(contextsModule, "useSidebarControls").mockReturnValue({ collapseOnMobile, registerOpenMenu })

    vi.spyOn(hooksModule, "isDraftId").mockImplementation(() => false)
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorName: () => "Ariadne",
      getActorAvatar: () => null,
    } as unknown as ReturnType<typeof hooksModule.useActors>)

    vi.spyOn(inputModeModule, "useInputMode").mockImplementation(() => touchState.inputMode)
    vi.spyOn(touchCapableModule, "useTouchCapable").mockImplementation(() => touchState.touchCapable)

    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((({
      date,
      className,
    }: {
      date: string
      className?: string
    }) => <span className={className}>{date}</span>) as unknown as typeof relativeTimeModule.RelativeTime)

    spyOnExport(drawerModule, "Drawer").mockReturnValue((({
      open,
      children,
    }: {
      open: boolean
      children: ReactNode
    }) => (open ? <div>{children}</div> : null)) as unknown as typeof drawerModule.Drawer)
    spyOnExport(drawerModule, "DrawerContent").mockReturnValue((({
      children,
      className,
    }: {
      children: ReactNode
      className?: string
    }) => <div className={className}>{children}</div>) as unknown as typeof drawerModule.DrawerContent)
    spyOnExport(drawerModule, "DrawerDescription").mockReturnValue((({
      children,
      className,
    }: {
      children: ReactNode
      className?: string
    }) => <div className={className}>{children}</div>) as unknown as typeof drawerModule.DrawerDescription)
    spyOnExport(drawerModule, "DrawerTitle").mockReturnValue((({
      children,
      className,
    }: {
      children: ReactNode
      className?: string
    }) => <div className={className}>{children}</div>) as unknown as typeof drawerModule.DrawerTitle)

    vi.spyOn(streamSettingsModule, "useStreamSettings").mockReturnValue({
      openStreamSettings,
    } as unknown as ReturnType<typeof streamSettingsModule.useStreamSettings>)
  })

  afterEach(() => {
    vi.useRealTimers()
    resetSidebarHeldThreadsStore()
  })

  it("opens the mobile action drawer with the latest preview on long press", async () => {
    const stream = createStream()

    renderWithRouter(
      <StreamItem workspaceId="workspace_1" stream={stream} isActive={false} unreadCount={1} mentionCount={0} />
    )

    const link = screen.getByRole("link", { name: /general/i })

    fireEvent.touchStart(link, {
      touches: [{ clientX: 16, clientY: 16 }],
    })

    await act(async () => {
      vi.advanceTimersByTime(500)
    })

    expect(screen.getByText("Ariadne")).toBeInTheDocument()
    expect(screen.getByText("Latest update from the stream")).toBeInTheDocument()

    fireEvent.click(screen.getByRole("button", { name: "Settings" }))

    expect(openStreamSettings).toHaveBeenCalledWith("stream_general")
  })

  it("should keep a title-only row to one line while an agent works, signalling through the avatar dot", () => {
    touchState.inputMode = "mouse"
    vi.spyOn(agentActivityModule, "useAgentActivityForStream").mockReturnValue([
      { personaName: "Ada" } as unknown as ActiveAgentSession,
    ])
    const stream = createStream()

    renderWithRouter(
      <StreamItem workspaceId="workspace_1" stream={stream} isActive={false} unreadCount={0} mentionCount={0} compact />
    )

    expect(screen.queryByText("Ada is working…")).not.toBeInTheDocument()
    expect(screen.getByLabelText("Agent working")).toBeInTheDocument()
  })

  it("should flag an unseen reaction on the row with who reacted", () => {
    const stream = createStream({ unreadReaction: { emojis: ["👍"], actorId: "usr_2", actorType: "user", count: 1 } })

    renderWithRouter(
      <StreamItem workspaceId="workspace_1" stream={stream} isActive={false} unreadCount={0} mentionCount={0} />
    )

    expect(screen.getByRole("img", { name: "Ariadne reacted" })).toBeInTheDocument()
  })

  it("should show only the newest reaction on a compact row", () => {
    touchState.inputMode = "mouse"
    const stream = createStream({
      unreadReaction: { emojis: ["🎉", "👍"], actorId: "usr_2", actorType: "user", count: 2 },
    })

    renderWithRouter(
      <StreamItem workspaceId="workspace_1" stream={stream} isActive={false} unreadCount={0} mentionCount={0} compact />
    )

    const sticker = screen.getByRole("img", { name: "2 new reactions, latest from Ariadne" })
    expect(sticker.children).toHaveLength(1)
  })

  it("should mark the row open to guests when the channel is guest_public", () => {
    const stream = createStream({ visibility: Visibilities.GUEST_PUBLIC })

    renderWithRouter(
      <StreamItem workspaceId="workspace_1" stream={stream} isActive={false} unreadCount={0} mentionCount={0} />
    )

    expect(screen.getByLabelText("Open to guests")).toBeInTheDocument()
  })

  it("dims an Inbox row that is held (read, no unread left)", () => {
    touchState.inputMode = "mouse"
    const stream = createStream()
    const avatarRow = () => screen.getByText(/general/).parentElement!.parentElement!.parentElement!

    renderWithRouter(
      <StreamItem
        workspaceId="workspace_1"
        stream={stream}
        isActive={false}
        unreadCount={0}
        mentionCount={0}
        isInboxRow
        onClearFromInbox={vi.fn()}
      />
    )

    expect(avatarRow()).toHaveClass("opacity-60")
  })

  it("clears the row and does not navigate when the Settle button is clicked", () => {
    touchState.inputMode = "mouse"
    const stream = createStream()
    const onClearFromInbox = vi.fn()

    renderWithRouter(
      <StreamItem
        workspaceId="workspace_1"
        stream={stream}
        isActive={false}
        unreadCount={1}
        mentionCount={0}
        isInboxRow
        onClearFromInbox={onClearFromInbox}
      />
    )

    expect(screen.getByTestId("location-pathname").textContent).toBe("/")

    fireEvent.click(screen.getByRole("button", { name: "Settle" }))

    expect(onClearFromInbox).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId("location-pathname").textContent).toBe("/")
  })

  it("should dim a held thread and release it from the sidebar on Settle", () => {
    touchState.inputMode = "mouse"
    const stream = createStream({ held: true })
    const avatarRow = () => screen.getByText(/general/).parentElement!.parentElement!.parentElement!
    const { result } = renderHook(() => useHeldSidebarThreads("workspace_1"))
    act(() => holdSidebarThreads("workspace_1", [stream.id]))

    renderWithRouter(
      <StreamItem workspaceId="workspace_1" stream={stream} isActive={false} unreadCount={0} mentionCount={0} />
    )
    expect(avatarRow()).toHaveClass("opacity-60")

    fireEvent.click(screen.getByRole("button", { name: "Settle" }))

    expect({ held: result.current.has(stream.id), path: screen.getByTestId("location-pathname").textContent }).toEqual({
      held: false,
      path: "/",
    })
  })

  it("settles an Inbox row on a right swipe without navigating", () => {
    const stream = createStream()
    const onClearFromInbox = vi.fn()

    renderWithRouter(
      <StreamItem
        workspaceId="workspace_1"
        stream={stream}
        isActive={false}
        unreadCount={0}
        mentionCount={0}
        isInboxRow
        onClearFromInbox={onClearFromInbox}
      />
    )

    const link = screen.getByRole("link", { name: /general/i })
    fireEvent.touchStart(link, { touches: [{ clientX: 16, clientY: 16 }] })
    fireEvent.touchMove(link, { touches: [{ clientX: 136, clientY: 18 }] })
    fireEvent.touchEnd(link)
    fireEvent.click(link)

    expect({
      settled: onClearFromInbox.mock.calls.length,
      path: screen.getByTestId("location-pathname").textContent,
    }).toEqual({ settled: 1, path: "/" })
  })

  it("does not settle when a drag follows a long-press that opened the drawer", async () => {
    const stream = createStream()
    const onClearFromInbox = vi.fn()

    renderWithRouter(
      <StreamItem
        workspaceId="workspace_1"
        stream={stream}
        isActive={false}
        unreadCount={0}
        mentionCount={0}
        isInboxRow
        onClearFromInbox={onClearFromInbox}
      />
    )

    const link = screen.getByRole("link", { name: /general/i })
    fireEvent.touchStart(link, { touches: [{ clientX: 16, clientY: 16 }] })
    await act(async () => {
      vi.advanceTimersByTime(500)
    })
    fireEvent.touchMove(link, { touches: [{ clientX: 136, clientY: 18 }] })
    fireEvent.touchEnd(link)

    expect({
      settled: onClearFromInbox.mock.calls.length,
      drawerSettle: screen.queryByRole("button", { name: "Settle" }) !== null,
    }).toEqual({ settled: 0, drawerSettle: true })
  })
})

describe("StreamItemAvatar — decoration slot precedence (roadmap 1.4)", () => {
  const avatar = <ChannelIcon className="h-3.5 w-3.5" />

  it("a live call wins the slot over an agent-working signal", () => {
    render(<StreamItemAvatar workspaceId="workspace_1" icon={avatar} className="bg-muted" callActive agentActive />)
    expect(screen.getByRole("img", { name: "Call in progress" })).toBeInTheDocument()
    expect(screen.queryByRole("img", { name: "Agent working" })).not.toBeInTheDocument()
  })
})
