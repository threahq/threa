import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { MemoryRouter, Routes, Route } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  getWorkspaceIconUrl,
  type ConnectedWorkspace,
  type GuestDmPolicy,
  type User,
  type WorkspaceBootstrap,
} from "@threahq/types"
import { render, screen, userEvent, waitFor, within } from "@/test"
import * as authModule from "@/auth"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { seedWorkspaceCache, resetWorkspaceStoreCache } from "@/stores/workspace-store"
import { clearCallState, setCallPhase } from "@/stores/call-store"
import { resetWorkspaceTableRegistry } from "@/stores/workspace-table-registry"

type SeedData = Parameters<typeof seedWorkspaceCache>[1]
type StoredSettings = NonNullable<SeedData["metadata"]>["workspaceSettings"]
type CachedWorkspaceUser = SeedData["users"][number]
type CachedDmPeer = SeedData["dmPeers"][number]
import type { CallController } from "@/calls/call-manager"
import { CallLaunchProvider } from "@/components/call/call-launch-context"
import { CallManagerProvider } from "@/components/call/call-manager-context"
import { UserProfileModal } from "./user-profile-modal"

const WORKSPACE_ID = "workspace_1"
const PEER_ID = "usr_peer"

function cachedUser(overrides: Partial<CachedWorkspaceUser>): CachedWorkspaceUser {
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

function seed(
  dmPeers: CachedDmPeer[],
  peer: Partial<CachedWorkspaceUser> = {},
  otherWorkspaces?: ConnectedWorkspace[],
  guestDmPolicy?: GuestDmPolicy
) {
  seedWorkspaceCache(WORKSPACE_ID, {
    metadata:
      otherWorkspaces || guestDmPolicy
        ? {
            id: WORKSPACE_ID,
            workspaceId: WORKSPACE_ID,
            emojis: [],
            emojiWeights: {},
            commands: [],
            otherWorkspaces,
            workspaceSettings: guestDmPolicy ? ({ guestDmPolicy } as StoredSettings) : undefined,
            _cachedAt: Date.now(),
          }
        : undefined,
    workspace: {
      id: WORKSPACE_ID,
      name: "Workspace",
      slug: "workspace",
      createdAt: "2026-03-01T10:00:00Z",
      updatedAt: "2026-03-01T10:00:00Z",
      _cachedAt: Date.now(),
    },
    users: [
      cachedUser({ id: "usr_self", workosUserId: "workos_self", slug: "self", name: "Ada" }),
      cachedUser({ id: PEER_ID, workosUserId: "workos_peer", slug: "grace", name: "Grace", ...peer }),
    ],
    streams: [],
    memberships: [],
    dmPeers,
    personas: [],
    bots: [],
  })
}

function makeManager(): CallController {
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
  }
}

function renderModal(manager: CallController) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(workspaceKeys.bootstrap(WORKSPACE_ID), {} as WorkspaceBootstrap)
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/w/${WORKSPACE_ID}`]}>
        <CallManagerProvider manager={manager}>
          <CallLaunchProvider>
            <Routes>
              <Route
                path="/w/:workspaceId"
                element={<UserProfileModal userId={PEER_ID} open onOpenChange={() => {}} />}
              />
            </Routes>
          </CallLaunchProvider>
        </CallManagerProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const withDm: CachedDmPeer[] = [
  {
    id: `${WORKSPACE_ID}:stream_dm`,
    workspaceId: WORKSPACE_ID,
    userId: PEER_ID,
    streamId: "stream_dm",
    _cachedAt: Date.now(),
  },
]

beforeEach(() => {
  // A Dexie live snapshot left by the previous case outranks the seeded cache.
  resetWorkspaceTableRegistry()
  resetWorkspaceStoreCache()
  clearCallState()
  vi.spyOn(authModule, "useAuth").mockReturnValue({ user: { id: "workos_self" } } as ReturnType<
    typeof authModule.useAuth
  >)
  vi.spyOn(workspacesModule, "useCurrentWorkspaceUser").mockReturnValue({ id: "usr_self", role: "member" } as User)
})

afterEach(() => vi.restoreAllMocks())

describe("UserProfileModal — name", () => {
  it("should draw an emoji in the user's name as its art", () => {
    seed([], { name: "Grace 🚀" })
    renderModal(makeManager())
    const name = screen.getByText("Grace", { selector: "h2" })
    expect(within(name).getByRole("img", { name: "🚀" })).toBeInTheDocument()
  })
})

describe("UserProfileModal — Call entry point", () => {
  it("disables Call until a DM exists (v1 has no message-less DM materialization)", () => {
    seed([])
    renderModal(makeManager())
    expect(screen.getByRole("button", { name: /^Call$/i })).toBeDisabled()
  })

  it("starts a call on the existing DM stream when enabled", async () => {
    seed(withDm)
    const manager = makeManager()
    renderModal(manager)
    await userEvent.click(screen.getByRole("button", { name: /^Call$/i }))
    await waitFor(() =>
      expect(manager.startCall).toHaveBeenCalledWith({
        workspaceId: WORKSPACE_ID,
        streamId: "stream_dm",
        mode: "video",
      })
    )
  })

  it("disables Call while the viewer is already in a call", () => {
    seed(withDm)
    setCallPhase("connected")
    renderModal(makeManager())
    expect(screen.getByRole("button", { name: /^Call$/i })).toBeDisabled()
  })

  it("exposes the disabled reason through a focusable tooltip trigger, not a bare title", () => {
    seed([])
    renderModal(makeManager())
    const callBtn = screen.getByRole("button", { name: /^Call$/i })
    expect(callBtn).toBeDisabled()
    // A disabled button isn't focusable and screen readers ignore an ancestor's
    // `title`, so the reason lives on a focusable Radix tooltip trigger instead.
    const wrapper = callBtn.parentElement as HTMLElement
    expect(wrapper).toHaveAttribute("tabindex", "0")
    expect(wrapper).toHaveAttribute("data-state")
    expect(wrapper).not.toHaveAttribute("title")
  })
})

describe("UserProfileModal — host user copy", () => {
  it("should show the profile without Message or Call when the user is a copy of a host user", () => {
    seed(withDm, { originWorkspaceId: "workspace_host" })
    renderModal(makeManager())
    expect(screen.getByRole("heading", { name: "Grace" })).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /Message/i })).toBeNull()
    expect(screen.queryByRole("button", { name: /^Call$/i })).toBeNull()
  })
})

describe("UserProfileModal — origin workspace", () => {
  it("should show the origin workspace's icon and name when the workspace knows that workspace", () => {
    const iconKey = "avatars/workspace_host/workspace/1700000000000"
    seed(withDm, { originWorkspaceId: "workspace_host" }, [{ id: "workspace_host", name: "Harbor Co", iconKey }])
    renderModal(makeManager())
    expect(screen.getByText("Harbor Co")).toBeInTheDocument()
    expect(document.querySelector(`img[src="${getWorkspaceIconUrl("workspace_host", iconKey, 64)}"]`)).not.toBeNull()
  })

  it("should show the origin workspace's name and no image when that workspace has no icon", () => {
    seed(withDm, { originWorkspaceId: "workspace_host" }, [{ id: "workspace_host", name: "Harbor Co", iconKey: null }])
    renderModal(makeManager())
    const line = screen.getByText("Harbor Co").closest("p")!
    expect({ name: line.textContent, image: line.querySelector("img"), logo: line.querySelector("svg") }).toEqual({
      name: "Harbor Co",
      image: null,
      logo: null,
    })
  })

  it("should show no workspace line when the workspace does not know the origin workspace", () => {
    seed(withDm, { originWorkspaceId: "workspace_host" }, [{ id: "workspace_other", name: "Harbor Co", iconKey: null }])
    renderModal(makeManager())
    expect(screen.queryByText("Harbor Co")).toBeNull()
  })
})

describe("UserProfileModal — guest DM policy", () => {
  it("should offer Message to a guest only when the guest DM policy is open", () => {
    const offered = (policy: GuestDmPolicy) => {
      seed(withDm, { role: "guest" }, undefined, policy)
      const { unmount } = renderModal(makeManager())
      const message = screen.queryByRole("link", { name: /Message/i }) !== null
      unmount()
      return message
    }

    expect({ off: offered("off"), admins: offered("admins"), open: offered("open") }).toEqual({
      off: false,
      admins: false,
      open: true,
    })
  })

  it("should offer Message to a member whatever the guest DM policy is", () => {
    seed(withDm, {}, undefined, "off")
    renderModal(makeManager())
    expect(screen.getByRole("link", { name: /Message/i })).toBeInTheDocument()
  })
})

describe("UserProfileModal — role badge", () => {
  it("should show a Guest badge when the user is a guest", () => {
    seed(withDm, { role: "guest" })
    renderModal(makeManager())
    expect(screen.getByText("Guest")).toBeInTheDocument()
  })
})
