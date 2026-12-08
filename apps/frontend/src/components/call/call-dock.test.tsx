import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { act } from "@testing-library/react"
import { render, screen, userEvent } from "@/test"
import * as authModule from "@/auth"
import * as useMobileModule from "@/hooks/use-mobile"
import * as featureFlags from "@/hooks/use-feature-flags"
import { seedWorkspaceCache, resetWorkspaceStoreCache } from "@/stores/workspace-store"
import { resetWorkspaceTableRegistry } from "@/stores/workspace-table-registry"

type CachedWorkspaceUser = Parameters<typeof seedWorkspaceCache>[1]["users"][number]
import {
  clearCallState,
  getCallState,
  setCallSession,
  setCallPhase,
  setCallRoster,
  setCallActiveElsewhere,
  setDisplacedCall,
  type CallRosterParticipant,
} from "@/stores/call-store"
import { __resetCallPrefsForTests, getCallPrefs, setDesktopCallSurface } from "@/stores/call-prefs-store"
import { CallCaptureError, type CallController } from "@/calls/call-manager"
import { ApiError } from "@/api/client"
import { CallDock } from "./call-dock"
import { CallManagerProvider } from "./call-manager-context"
import { CallLaunchProvider, useCallLaunch, type CallLaunchRequest } from "./call-launch-context"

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
    userId: "usr_x",
    participantStatus: "joined",
    endpointId: "callep_x",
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

function LaunchButton({ request }: { request: CallLaunchRequest }) {
  const { launch } = useCallLaunch()
  return (
    <button type="button" onClick={() => launch(request)}>
      launch
    </button>
  )
}

function renderDock(
  manager: CallController,
  request: CallLaunchRequest = { workspaceId: WORKSPACE_ID, streamId: "stream_1", mode: "video" }
) {
  return render(
    <CallManagerProvider manager={manager}>
      <CallLaunchProvider>
        <LaunchButton request={request} />
        <CallDock />
      </CallLaunchProvider>
    </CallManagerProvider>
  )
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

function enterConnectedCall(roster: CallRosterParticipant[]) {
  act(() => {
    setCallSession({ callId: "call_1", workspaceId: WORKSPACE_ID, streamId: "stream_1", mode: "video" })
    setCallPhase("connected")
    setCallRoster(roster, 1)
  })
}

beforeEach(() => {
  clearCallState()
  resetWorkspaceStoreCache()
  resetWorkspaceTableRegistry()
  localStorage.clear()
  __resetCallPrefsForTests()
  // Default resolves to the floating square now; pin the sidebar dock so the dock-
  // specific cases below exercise their surface. The routing suite overrides per test.
  setDesktopCallSurface("sidebar")
  seedUsers()
  vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_self" } as ReturnType<typeof authModule.useUser>)
  vi.spyOn(featureFlags, "useFeatureFlag").mockReturnValue("off")
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("CallDock — idle", () => {
  it("shows the active-elsewhere chip when another tab holds the call", () => {
    renderDock(makeManager())
    act(() => setCallActiveElsewhere(true))
    expect(screen.getByText(/Call active in another tab/i)).toBeInTheDocument()
  })

  it("says where the call went after another device took it over, and offers it back", async () => {
    const manager = makeManager()
    renderDock(manager)
    // The manager writes this after its teardown; the surface it was rendering is
    // already gone, so this chip is the only thing left that explains why.
    act(() =>
      setDisplacedCall({
        callId: "call_1",
        workspaceId: WORKSPACE_ID,
        streamId: "stream_1",
        mode: "video",
        reason: "taken_over",
      })
    )

    expect(screen.getByText(/moved to another device/i)).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Rejoin here" }))
    // Asks for takeover outright: this chip only exists because the other device
    // holds the call, so a plain join would 409 and re-ask what the chip answered.
    expect(manager.startCall).toHaveBeenCalledWith(
      expect.objectContaining({ streamId: "stream_1", expectedCallId: "call_1", takeover: true })
    )
  })
})

describe("CallDock — connected roster", () => {
  it("renders a tile per joined participant with names, self marker, and mute + reconnecting state", () => {
    renderDock(makeManager())
    enterConnectedCall([
      participant({ userId: "usr_self", endpointId: "callep_self" }),
      participant({
        userId: "usr_peer",
        endpointId: "callep_peer",
        connectionStatus: "reconnecting",
        mediaState: { muted: true },
      }),
    ])
    const tiles = screen.getAllByTestId("call-tile")
    expect(tiles).toHaveLength(2)
    expect(screen.getByText("Ada (you)")).toBeInTheDocument()
    expect(screen.getByText("Grace")).toBeInTheDocument()
    // Peer is muted + reconnecting.
    expect(screen.getByLabelText("Muted")).toBeInTheDocument()
    expect(screen.getByText(/Reconnecting/i)).toBeInTheDocument()
  })

  it("dispatches mute, camera, and leave to the manager (success stays silent — INV-63)", async () => {
    const manager = makeManager()
    renderDock(manager)
    enterConnectedCall([participant({ userId: "usr_self", endpointId: "callep_self" })])

    await userEvent.click(screen.getByLabelText("Mute"))
    expect(manager.setMuted).toHaveBeenCalledWith(true)

    await userEvent.click(screen.getByLabelText("Turn camera on"))
    expect(manager.setCameraOn).toHaveBeenCalledWith(true)

    await userEvent.click(screen.getByLabelText("Leave call"))
    expect(manager.leaveCall).toHaveBeenCalled()
  })
})

describe("CallDock — pre-join permission taxonomy", () => {
  async function launchWithError(name: string, message = "") {
    // The taxonomy is derived from startCall's own typed capture failure (single
    // media acquisition in the manager), so the fake manager rejects startCall with
    // a CallCaptureError wrapping the raw getUserMedia DOMException.
    const startCall = vi.fn(async () => {
      throw new CallCaptureError("capture_failed", Object.assign(new Error(message), { name }))
    })
    renderDock(makeManager({ startCall }))
    await userEvent.click(screen.getByText("launch"))
  }

  it("renders denied copy for a plain permission denial", async () => {
    await launchWithError("NotAllowedError", "Permission denied")
    expect(await screen.findByText(/Microphone access denied/i)).toBeInTheDocument()
  })

  it("starts the call through the manager on launch", async () => {
    const manager = makeManager()
    renderDock(manager)
    await userEvent.click(screen.getByText("launch"))
    expect(manager.startCall).toHaveBeenCalledWith({ workspaceId: WORKSPACE_ID, streamId: "stream_1", mode: "video" })
  })

  it("ignores a launch while already in a call (no stale join_error)", async () => {
    const manager = makeManager()
    renderDock(manager)
    enterConnectedCall([participant({ userId: "usr_self", endpointId: "callep_self" })])
    await userEvent.click(screen.getByText("launch"))
    expect(manager.startCall).not.toHaveBeenCalled()
  })

  it("offers to move the call here when another device holds it, and retries with takeover", async () => {
    // The server's 409 for "this user already has a live endpoint elsewhere".
    const startCall = vi.fn(async () => {
      throw new ApiError(409, "CALL_ENDPOINT_ACTIVE", "An active endpoint already exists for this user")
    })
    const manager = makeManager({ startCall })
    renderDock(manager)

    await userEvent.click(screen.getByText("launch"))
    expect(await screen.findByText(/in this call on another device/i)).toBeInTheDocument()
    // A choice, not a failure — no generic retry affordance.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull()

    await userEvent.click(screen.getByRole("button", { name: "Join on this device" }))
    expect(startCall).toHaveBeenLastCalledWith({
      workspaceId: WORKSPACE_ID,
      streamId: "stream_1",
      mode: "video",
      takeover: true,
    })
  })

  it("should ignore a second launch while the first is still awaiting the server", async () => {
    // phase stays "idle" until the REST start resolves, so only the provider's
    // synchronous in-flight guard separates this from startCall's "already
    // active" throw — which would paint a false join_error over a live join
    // (StrictMode double effect on the ?call= path, or a double-tap).
    const { toast } = await import("sonner")
    const error = vi.spyOn(toast, "error").mockReturnValue("t" as never)
    const startCall = vi.fn(() => new Promise<void>(() => {}))
    renderDock(makeManager({ startCall }))

    await userEvent.click(screen.getByText("launch"))
    await userEvent.click(screen.getByText("launch"))

    expect(startCall).toHaveBeenCalledTimes(1)
    expect(error).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull()
  })

  it("should call startCall inside the click when a launch runs, before any await", async () => {
    const startCall = vi.fn(async () => {})
    const callsDuringClick: number[] = []
    function SyncProbe() {
      const { launch } = useCallLaunch()
      return (
        <button
          type="button"
          onClick={() => {
            launch({ workspaceId: WORKSPACE_ID, streamId: "stream_1", mode: "video" })
            callsDuringClick.push(startCall.mock.calls.length)
          }}
        >
          probe
        </button>
      )
    }
    render(
      <CallManagerProvider manager={makeManager({ startCall })}>
        <CallLaunchProvider>
          <SyncProbe />
        </CallLaunchProvider>
      </CallManagerProvider>
    )

    await userEvent.click(screen.getByText("probe"))

    expect(callsDuringClick).toEqual([1])
  })

  it("should say the call ended and offer no retry when the start 409s CALL_ENDED", async () => {
    const { toast } = await import("sonner")
    const info = vi.spyOn(toast, "info").mockReturnValue("t" as never)
    const error = vi.spyOn(toast, "error").mockReturnValue("t" as never)
    const startCall = vi.fn(async () => {
      throw new ApiError(409, "CALL_ENDED", "Call ended")
    })
    renderDock(makeManager({ startCall }))

    await userEvent.click(screen.getByText("launch"))

    expect({
      info: info.mock.calls,
      error: error.mock.calls,
      retry: screen.queryByRole("button", { name: "Try again" }),
    }).toEqual({ info: [["This call has ended"]], error: [], retry: null })
  })

  it("never takes over on a first attempt", async () => {
    const manager = makeManager()
    renderDock(manager)
    await userEvent.click(screen.getByText("launch"))
    // The launch request is passed through untouched — a plain join carries no
    // takeover, so the server's 409 (and the prompt) is what introduces it.
    expect(manager.startCall).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID,
      streamId: "stream_1",
      mode: "video",
    })
  })
})

describe("CallDock — mobile drawer vs desktop dock", () => {
  function forceMobile(value: boolean) {
    vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(value)
  }

  it("opens the drawer to the compact bar on connect (no camera), controls live", async () => {
    forceMobile(true)
    const manager = makeManager()
    renderDock(manager)
    enterConnectedCall([participant({ userId: "usr_self", endpointId: "callep_self" })])
    // Mobile now opens into the first open state (compact bar), not the min Tab.
    expect(screen.getByTestId("mobile-call-drawer")).toHaveAttribute("data-mode", "compact")
    await userEvent.click(screen.getByLabelText("Leave call"))
    expect(manager.leaveCall).toHaveBeenCalled()
  })
})

describe("CallDock — lock-screen media session title", () => {
  function seedStreams(
    streams: Array<{ id: string; type: string; slug?: string | null; displayName?: string | null }>,
    dmPeers: Array<{ streamId: string; userId: string }> = []
  ) {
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
      streams: streams.map((s) => ({ ...s, workspaceId: WORKSPACE_ID, _cachedAt: Date.now() })),
      memberships: [],
      dmPeers: dmPeers.map((p) => ({ ...p, workspaceId: WORKSPACE_ID, _cachedAt: Date.now() })),
      personas: [],
      bots: [],
    } as unknown as Parameters<typeof seedWorkspaceCache>[1])
  }

  it("resolves a DM to the peer's name — the case a hand-rolled lookup gets wrong", () => {
    // A DM the viewer can open is not necessarily in the streams cache, and its
    // `displayName` is null on the wire; only the peer lookup gets this right.
    seedStreams([], [{ streamId: "stream_dm", userId: "usr_peer" }])
    const manager = makeManager()
    renderDock(manager)
    act(() => {
      setCallSession({ callId: "call_1", workspaceId: WORKSPACE_ID, streamId: "stream_dm", mode: "video" })
      setCallPhase("connected")
      setCallRoster([participant({ userId: "usr_self", endpointId: "callep_self" })], 1)
    })
    expect(manager.setCallTitle).toHaveBeenCalledWith("Grace")
  })
})

describe("CallDock — desktop surface routing", () => {
  it("routes fullscreen joining and connected states as a peer surface and remembers it", async () => {
    setDesktopCallSurface("fullscreen")
    renderDock(makeManager())
    act(() => setCallSession({ callId: "call_1", workspaceId: WORKSPACE_ID, streamId: "stream_1", mode: "video" }))
    expect(screen.getByTestId("desktop-call-fullscreen")).toHaveAttribute("data-phase", "joining")
    expect(screen.getByText("Connecting…")).toBeInTheDocument()

    act(() => {
      setCallPhase("connected")
      setCallRoster([participant({ userId: "usr_self", endpointId: "callep_self" })], 1)
    })
    expect(screen.getByTestId("desktop-call-fullscreen")).toHaveAttribute("data-phase", "connected")
    expect(screen.getByTestId("call-layout-slot")).toBeInTheDocument()
    expect(screen.getByLabelText("Leave call")).toBeInTheDocument()

    const placementPicker = screen.getByLabelText("Change thumbnail placement. Current: Below video")
    expect(placementPicker).not.toHaveTextContent("Bottom")
    await userEvent.click(placementPicker)
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Thumbnails beside video" }))
    expect(getCallPrefs().filmstripSide).toBe("side")
  })

  it("the square's Dock to the side flips to the dock and records the override + last", async () => {
    setDesktopCallSurface("floating")
    renderDock(makeManager())
    enterConnectedCall([participant({ userId: "usr_self", endpointId: "callep_self" })])
    expect(screen.getByTestId("floating-call-square")).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText(/Change call view/))
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Sidebar" }))
    expect(screen.getByTestId("desktop-call-dock")).toBeInTheDocument()
    expect(screen.queryByTestId("floating-call-square")).toBeNull()
    expect(getCallState().desktopSurfaceOverride).toBe("sidebar")
    expect(getCallPrefs().lastDesktopSurface).toBe("sidebar")
    expect(screen.getByLabelText(/Change call view/)).toHaveFocus()
  })
})
