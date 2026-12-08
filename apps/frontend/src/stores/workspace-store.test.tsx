import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { renderHook, act, waitFor } from "@testing-library/react"
import { LabelableResourceTypes } from "@threahq/types"
import { db, type CachedLabelAssignment, type CachedWorkspaceUser } from "@/db"
import { resetWorkspaceTableRegistry } from "./workspace-table-registry"
import {
  resetWorkspaceStoreCache,
  seedWorkspaceCache,
  upsertWorkspaceUserInCache,
  useWorkspaceLabelAssignments,
  useWorkspaceUsers,
} from "./workspace-store"

function makeUser(overrides: Partial<CachedWorkspaceUser> = {}): CachedWorkspaceUser {
  return {
    id: "user_1",
    workspaceId: "workspace_1",
    workosUserId: "workos_1",
    email: "kris@example.com",
    role: "owner",
    slug: "kris",
    name: "Kris",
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
  }
}

function seedWithUsers(users: CachedWorkspaceUser[]): void {
  seedWorkspaceCache("workspace_1", {
    workspace: {
      id: "workspace_1",
      name: "Workspace",
      slug: "workspace",
      createdAt: "2026-03-01T10:00:00Z",
      updatedAt: "2026-03-01T10:00:00Z",
      _cachedAt: Date.now(),
    },
    users,
    streams: [],
    memberships: [],
    dmPeers: [],
    personas: [],
    bots: [],
  })
}

describe("workspace store cache subscriptions", () => {
  beforeEach(() => {
    resetWorkspaceStoreCache()
    resetWorkspaceTableRegistry()
  })

  afterEach(() => {
    resetWorkspaceTableRegistry()
    vi.restoreAllMocks()
  })

  it("patches the in-memory cache so a freshly-mounted reader sees a status change on its first render", () => {
    act(() => seedWithUsers([makeUser({ statusEmoji: null, statusText: null })]))

    act(() => {
      upsertWorkspaceUserInCache("workspace_1", makeUser({ statusEmoji: "dart", statusText: "Focus" }))
    })

    // A fresh mount (the status picker remounts every time it opens) reads the
    // in-memory cache synchronously before useLiveQuery resolves. Without the
    // patch it would seed its editor from the stale pre-change snapshot.
    const { result } = renderHook(() => useWorkspaceUsers("workspace_1"))
    expect(result.current.map((u) => ({ emoji: u.statusEmoji, text: u.statusText }))).toEqual([
      { emoji: "dart", text: "Focus" },
    ])
  })

  it("follows an emptied IDB rather than stranding the stale bootstrap cache", async () => {
    await db.labelAssignments.clear()
    const assignment: CachedLabelAssignment = {
      id: "workspace_1:stream:stream_1:label_1:user_1",
      workspaceId: "workspace_1",
      labelId: "label_1",
      resourceType: LabelableResourceTypes.STREAM,
      resourceId: "stream_1",
      userId: "user_1",
      assignedAt: "2026-03-01T10:00:00Z",
      _cachedAt: Date.now(),
    }

    // Bootstrap writes IDB and seeds the in-memory cache from the same data.
    await db.labelAssignments.put(assignment)
    act(() => {
      seedWorkspaceCache("workspace_1", {
        workspace: {
          id: "workspace_1",
          name: "Workspace",
          slug: "workspace",
          createdAt: "2026-03-01T10:00:00Z",
          updatedAt: "2026-03-01T10:00:00Z",
          _cachedAt: Date.now(),
        },
        users: [],
        streams: [],
        memberships: [],
        dmPeers: [],
        personas: [],
        bots: [],
        labelAssignments: [assignment],
      })
    })

    const { result } = renderHook(() => useWorkspaceLabelAssignments("workspace_1"))
    await waitFor(() => expect(result.current.map((a) => a.id)).toEqual([assignment.id]))

    // A socket unassign deletes the row from IDB but never touches the in-memory
    // cache. The reader must reflect the emptied IDB, not keep returning the
    // stale cached row until the next bootstrap.
    await act(async () => {
      await db.labelAssignments.delete(assignment.id)
    })

    await waitFor(() => expect(result.current).toEqual([]))
  })

  it("an incremental socket delete still empties the hook", async () => {
    // Same contract as the case above, re-asserted through the shared registry:
    // an emptied IDB must win over the bootstrap cache, or a socket unassign is
    // masked until the next bootstrap.
    await db.labelAssignments.clear()
    const assignment: CachedLabelAssignment = {
      id: "workspace_1:stream:stream_9:label_9:user_1",
      workspaceId: "workspace_1",
      labelId: "label_9",
      resourceType: LabelableResourceTypes.STREAM,
      resourceId: "stream_9",
      userId: "user_1",
      assignedAt: "2026-03-01T10:00:00Z",
      _cachedAt: Date.now(),
    }
    await db.labelAssignments.put(assignment)
    act(() => {
      seedWorkspaceCache("workspace_1", {
        workspace: {
          id: "workspace_1",
          name: "Workspace",
          slug: "workspace",
          createdAt: "2026-03-01T10:00:00Z",
          updatedAt: "2026-03-01T10:00:00Z",
          _cachedAt: Date.now(),
        },
        users: [],
        streams: [],
        memberships: [],
        dmPeers: [],
        personas: [],
        bots: [],
        labelAssignments: [assignment],
      })
    })

    const { result } = renderHook(() => useWorkspaceLabelAssignments("workspace_1"))
    await waitFor(() => expect(result.current.map((a) => a.id)).toEqual([assignment.id]))

    await act(async () => {
      await db.labelAssignments.delete(assignment.id)
    })

    await waitFor(() => expect(result.current).toEqual([]))
  })
})
