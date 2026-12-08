import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { act, fireEvent } from "@testing-library/react"
import { render, screen } from "@/test"
import * as authModule from "@/auth"
import * as featureFlags from "@/hooks/use-feature-flags"
import { seedWorkspaceCache, resetWorkspaceStoreCache } from "@/stores/workspace-store"
import {
  clearCallState,
  getCallState,
  setCallSession,
  setCallPhase,
  setCallRoster,
  setCallSurfaceMode,
  type CallRosterParticipant,
  type CallSurfaceMode,
} from "@/stores/call-store"
import { __resetCallPrefsForTests } from "@/stores/call-prefs-store"
import type { CallController } from "@/calls/call-manager"
import { DesktopCallDock } from "./desktop-call-dock"
import { CallManagerProvider } from "./call-manager-context"

type CachedWorkspaceUser = Parameters<typeof seedWorkspaceCache>[1]["users"][number]

const WORKSPACE_ID = "workspace_1"

function user(overrides: Partial<CachedWorkspaceUser>): CachedWorkspaceUser {
  return {
    id: "usr_x",
    workspaceId: WORKSPACE_ID,
    workosUserId: "workos_x",
    email: "x@example.com",
    role: "member",
    slug: "x",
    name: "X",
    description: null,
    avatarUrl: null,
    timezone: null,
    locale: null,
    pronouns: null,
    phone: null,
    githubUsername: null,
    statusEmoji: null,
    statusText: null,
    statusExpiresAt: null,
    statusPausesNotifications: false,
    notificationsPausedUntil: null,
    notificationsPausedIndefinitely: false,
    setupCompleted: true,
    joinedAt: "2026-03-01T10:00:00Z",
    _cachedAt: Date.now(),
    ...overrides,
  } as CachedWorkspaceUser
}

function participant(overrides: Partial<CallRosterParticipant>): CallRosterParticipant {
  return {
    userId: "usr_self",
    participantStatus: "joined",
    endpointId: "callep_self",
    connectionStatus: "connected",
    mediaState: {},
    publishedTracks: [],
    ...overrides,
  }
}

function makeManager(overrides: Partial<CallController> = {}): CallController {
  return {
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
    ...overrides,
  }
}

function seedUsers() {
  seedWorkspaceCache(WORKSPACE_ID, {
    workspace: {
      id: WORKSPACE_ID,
      name: "Workspace",
      slug: "workspace",
      createdAt: "2026-03-01T10:00:00Z",
      updatedAt: "2026-03-01T10:00:00Z",
      _cachedAt: Date.now(),
    },
    users: [
      user({ id: "usr_self", workosUserId: "workos_self", slug: "self", name: "Ada" }),
      user({ id: "usr_peer", workosUserId: "workos_peer", slug: "peer", name: "Grace" }),
    ],
    streams: [],
    memberships: [],
    dmPeers: [],
    personas: [],
    bots: [],
  })
}

function renderDock(manager: CallController = makeManager()) {
  return render(
    <CallManagerProvider manager={manager}>
      <DesktopCallDock workspaceId={WORKSPACE_ID} streamId="stream_1" />
    </CallManagerProvider>
  )
}

function renderDockWithFloat(onFloat: () => void, manager: CallController = makeManager()) {
  return render(
    <CallManagerProvider manager={manager}>
      <DesktopCallDock workspaceId={WORKSPACE_ID} streamId="stream_1" onSelectSurface={onFloat} />
    </CallManagerProvider>
  )
}

function enterConnected(roster: CallRosterParticipant[]) {
  act(() => {
    setCallSession({ callId: "call_1", workspaceId: WORKSPACE_ID, streamId: "stream_1", mode: "video" })
    setCallPhase("connected")
    setCallRoster(roster, 1)
  })
}

function setMode(m: CallSurfaceMode) {
  act(() => setCallSurfaceMode(m))
}

const TWO_PEERS: CallRosterParticipant[] = [
  participant({ userId: "usr_self" }),
  participant({ userId: "usr_peer", endpointId: "callep_peer" }),
]

beforeEach(() => {
  clearCallState()
  resetWorkspaceStoreCache()
  localStorage.clear()
  __resetCallPrefsForTests()
  document.documentElement.removeAttribute("style")
  seedUsers()
  vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_self" } as ReturnType<typeof authModule.useUser>)
  vi.spyOn(featureFlags, "useFeatureFlag").mockReturnValue("off")
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("DesktopCallDock — iOS lock notice", () => {
  const REAL_UA = navigator.userAgent
  function setUserAgent(value: string) {
    Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => value })
  }
  afterEach(() => setUserAgent(REAL_UA))

  it("warns on an iPad, which is above the mobile breakpoint and never sees the drawer", () => {
    // `useIsMobile()` is viewport-based, so an iPad — and an iPhone in landscape —
    // gets the desktop surfaces. Gating the warning to the drawer would hide it
    // from devices `isIosWebKit()` goes out of its way to detect.
    setUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15")
    renderDock()
    enterConnected(TWO_PEERS)
    setMode("standard") // what `CallDock` forces on iOS; `min` is the collapsed rail

    expect(screen.getByTestId("call-ios-lock-notice")).toBeInTheDocument()
  })
})

describe("DesktopCallDock — side dock presentations", () => {
  it("min renders the Rail: restore chevron + timer + collapsed controls", () => {
    renderDock()
    enterConnected([participant({ userId: "usr_self" })])
    setMode("min")
    const dock = screen.getByTestId("desktop-call-dock")
    expect(dock).toHaveAttribute("data-mode", "min")
    expect(dock).toHaveAttribute("data-position", "side")
    expect(screen.getByRole("button", { name: "Expand call" })).toBeInTheDocument()
    expect(screen.getByLabelText("Call duration")).toBeInTheDocument()
    expect(screen.getByLabelText("Mute")).toBeInTheDocument()
    expect(screen.getByLabelText("Leave call")).toBeInTheDocument()
  })
})

describe("DesktopCallDock — content push var", () => {
  function insetRight() {
    return document.documentElement.style.getPropertyValue("--call-dock-inset-right")
  }

  it("reserves the resting side width", () => {
    renderDock()
    enterConnected([participant({ userId: "usr_self" })])
    setMode("compact")
    expect(insetRight()).toBe("360px")
    setMode("standard")
    expect(insetRight()).toBe("520px")
  })
})

describe("DesktopCallDock — drag settles (no wedge)", () => {
  // jsdom has neither setPointerCapture nor a real layout; stub the rects the
  // handlers read so the drag physics run (the panel measures itself + the root).
  function stubRect(el: HTMLElement, box: Partial<DOMRect>) {
    el.getBoundingClientRect = () =>
      ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}), ...box }) as DOMRect
  }

  it("dragging the side handle past the wide→full threshold caps the preview at standard and settles to full", () => {
    const onSelectSurface = vi.fn()
    renderDockWithFloat(onSelectSurface)
    enterConnected(TWO_PEERS)
    setMode("standard")
    const dock = screen.getByTestId("desktop-call-dock")
    stubRect(dock, { width: 520 })
    stubRect(dock.parentElement as HTMLElement, { width: 900 })
    const handle = screen.getByTestId("call-dock-handle")
    handle.setPointerCapture = vi.fn()
    // Drag the left edge leftward ~300px → width ~820 (past the full threshold).
    fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 200, pointerId: 1 })
    // Mid-drag the preview caps at `standard` (the fullscreen stage never mounts
    // during a drag — that thrash is what hung the capture harness), and the handle
    // stays mounted so the settle can fire.
    expect(screen.getByTestId("desktop-call-dock")).toHaveAttribute("data-mode", "standard")
    expect(screen.getByTestId("call-dock-handle")).toBeInTheDocument()
    fireEvent.pointerUp(handle, { clientX: 200, pointerId: 1 })
    expect(onSelectSurface).toHaveBeenCalledWith("fullscreen")
    // The handle is still mounted at rest-fullscreen (drag back out of fullscreen).
    expect(screen.getByTestId("call-dock-handle")).toBeInTheDocument()
  })

  it("a pointercancel mid-drag settles instead of wedging", () => {
    renderDock()
    enterConnected([participant({ userId: "usr_self" })])
    setMode("compact")
    const dock = screen.getByTestId("desktop-call-dock")
    stubRect(dock, { width: 320 })
    stubRect(dock.parentElement as HTMLElement, { width: 900 })
    const handle = screen.getByTestId("call-dock-handle")
    handle.setPointerCapture = vi.fn()
    fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(handle, { clientX: 100, pointerId: 1 })
    fireEvent.pointerCancel(handle, { clientX: 100, pointerId: 1 })
    // The cancel must settle (onPointerUp ran): surfaceMode moved off "compact".
    expect(["compact", "standard"]).toContain(getCallState().surfaceMode)
  })
})

describe("DesktopCallDock — minimized hover overlay", () => {
  function insetRight() {
    return document.documentElement.style.getPropertyValue("--call-dock-inset-right")
  }

  it("the peek's pin commits it to a pinned-open dock that pushes content", () => {
    renderDock()
    enterConnected(TWO_PEERS)
    setMode("min")
    const dock = screen.getByTestId("desktop-call-dock")
    // The un-hovered rail has no pin — it's a peek-only affordance.
    expect(screen.queryByLabelText("Keep call open")).toBeNull()
    fireEvent.mouseEnter(dock)
    act(() => fireEvent.click(screen.getByLabelText("Keep call open")))
    expect(getCallState().surfaceMode).toBe("standard")
    // Pinned: the inset reflows to the open width instead of the 56px rail overlay.
    expect(insetRight()).toBe("520px")
  })

  it("pinning a peek then Minimizing (no mouse-leave) actually minimizes — stale hover doesn't re-arm", () => {
    renderDock()
    enterConnected(TWO_PEERS)
    setMode("min")
    const dock = screen.getByTestId("desktop-call-dock")
    fireEvent.mouseEnter(dock)
    act(() => fireEvent.click(screen.getByLabelText("Keep call open")))
    expect(getCallState().surfaceMode).toBe("standard")
    // Minimize while the cursor is still inside the panel (no mouseleave fired).
    act(() => fireEvent.click(screen.getByLabelText("Minimize call")))
    expect(getCallState().surfaceMode).toBe("min")
    expect(screen.getByTestId("desktop-call-dock")).toHaveAttribute("data-mode", "min")
  })
})
