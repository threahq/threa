import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render, renderHook, waitFor } from "@testing-library/react"
import { useSyncExternalStore } from "react"
import { whenReadsSettled } from "./apply-window"
import { db, type CachedWorkspaceUser } from "@/db"
import { resetWorkspaceStoreCache, useWorkspaceUsers } from "./workspace-store"
import {
  getWorkspaceTableSnapshot,
  resetWorkspaceTableRegistry,
  subscribeWorkspaceTable,
} from "./workspace-table-registry"

const WORKSPACE = "workspace_1"
const OTHER_WORKSPACE = "workspace_2"

function makeUser(id: string, overrides: Partial<CachedWorkspaceUser> = {}): CachedWorkspaceUser {
  return {
    id,
    workspaceId: WORKSPACE,
    workosUserId: `workos_${id}`,
    email: `${id}@example.com`,
    role: "member",
    slug: id,
    name: id,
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
    _cachedAt: 1,
    ...overrides,
  }
}

function useRegistryRows(workspaceId: string): CachedWorkspaceUser[] | undefined {
  return useSyncExternalStore(
    (listener) => subscribeWorkspaceTable(workspaceId, "users", listener),
    () => getWorkspaceTableSnapshot(workspaceId, "users"),
    () => getWorkspaceTableSnapshot(workspaceId, "users")
  )
}

describe("workspace table registry", () => {
  beforeEach(async () => {
    resetWorkspaceTableRegistry()
    resetWorkspaceStoreCache()
    await db.workspaceUsers.clear()
  })

  afterEach(() => {
    resetWorkspaceTableRegistry()
    vi.restoreAllMocks()
  })

  it("should keep the apply barrier open until a subscribed table read has finished", async () => {
    let releaseRead!: () => void
    const held = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const get = db.unreadState.get.bind(db.unreadState)
    const read = vi
      .spyOn(db.unreadState, "get")
      .mockImplementation((key) => get(key).then((value) => held.then(() => value)))
    const unsubscribe = subscribeWorkspaceTable(WORKSPACE, "unreadState", () => {})
    try {
      await waitFor(() => expect(read).toHaveBeenCalled())
      let settled = false
      const barrier = whenReadsSettled().then(() => {
        settled = true
      })
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(settled).toBe(false)
      releaseRead()
      await barrier
      await waitFor(() => expect(getWorkspaceTableSnapshot(WORKSPACE, "unreadState")).toEqual([]))
    } finally {
      releaseRead()
      unsubscribe()
    }
  })

  it("a subscriber that mounts after the first emission gets the current snapshot synchronously", async () => {
    await db.workspaceUsers.put(makeUser("user_1"))
    const { result } = renderHook(() => useRegistryRows(WORKSPACE))
    await waitFor(() => expect(result.current).toHaveLength(1))

    const seen: (number | undefined)[] = []
    function LateConsumer() {
      const rows = useWorkspaceUsers(WORKSPACE)
      seen.push(rows.length)
      return null
    }
    render(<LateConsumer />)

    expect(seen[0]).toBe(1)
  })

  it("switching workspaces does not leak the previous workspace's rows", async () => {
    await db.workspaceUsers.bulkPut([makeUser("user_1"), makeUser("user_other", { workspaceId: OTHER_WORKSPACE })])

    const { result, rerender } = renderHook(({ workspaceId }) => useWorkspaceUsers(workspaceId), {
      initialProps: { workspaceId: WORKSPACE },
    })
    await waitFor(() => expect(result.current.map((row) => row.id)).toEqual(["user_1"]))

    rerender({ workspaceId: OTHER_WORKSPACE })
    await waitFor(() => expect(result.current.map((row) => row.id)).toEqual(["user_other"]))
  })
})
