import { useEffect, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, waitFor } from "@/test"
import { AuthProvider, useAuth } from "@/auth"
import { AccountScopeProvider, useAccountScope, type AccountScopeValue } from "@/auth/account-scope"
import { setLastWorkspaceId } from "@/lib/last-workspace"
import { runAccountOwnedWork } from "@/sync/account-fence"
import { reportAccountMismatch } from "@/api/account-assertion"
import { hasSeededWorkspaceCache, seedWorkspaceCache } from "@/stores/workspace-store"
import { addIncomingCall, getIncomingCalls } from "@/stores/incoming-call-store"
import { getFloatingSurfaceGeometry, publishFloatingSurfaceGeometry } from "@/stores/floating-surface-geometry-store"
import { accountDbName, getActiveDb, type CachedWorkspace } from "@/db"
import { setStorageAccount } from "@/lib/account-storage"
import { TEST_STORAGE_ACCOUNT } from "@/test/setup"

// PR-4a headline test. Mounts the real AuthProvider + AccountScopeProvider
// (not the full App: that drags in socket.io, the router, and every route
// component, which are unrelated to PR-4a's logic and make the test brittle —
// INV-22). The data layers under test (per-account IndexedDB, QueryClient,
// module store caches) are exercised through their real implementations
// (INV-39).

const WORKSPACE: CachedWorkspace = {
  id: "workspace_A",
  name: "A workspace",
  slug: "a-workspace",
  createdAt: "2026-05-01T00:00:00Z",
  updatedAt: "2026-05-01T00:00:00Z",
  _cachedAt: Date.now(),
}

const QUERY_KEY = ["account-scope-test", "workspace_A"]

function meResponse(id: string): Response {
  return {
    status: 200,
    ok: true,
    json: async () => ({ id, email: `${id}@example.com`, name: id }),
  } as unknown as Response
}

/** Stub /api/auth/me (account A until switched) and /api/accounts/switch. */
function installFetchStub() {
  let activeId = "workos_A"
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString()
    if (url.endsWith("/api/accounts/switch")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { targetUserId: string }
      activeId = body.targetUserId
      return { status: 200, ok: true, json: async () => ({ activeUserId: activeId }) } as unknown as Response
    }
    if (url.endsWith("/api/auth/me")) {
      return meResponse(activeId)
    }
    return { status: 404, ok: false, json: async () => ({}) } as unknown as Response
  })
  vi.stubGlobal("fetch", fetchMock)
}

// Landing paths requested by the provider, in order. The real router is not
// mounted here, so the injected navigation records instead of navigating.
const landings: string[] = []

interface MountOptions {
  /** Mounted inside the keyed per-account subtree, alongside the probe. */
  children?: ReactNode
  landAt?: (path: string) => void | Promise<unknown>
}

function mountScopeTree(opts?: MountOptions) {
  const handle: { current: AccountScopeValue | null } = { current: null }
  const identity: { current: { id: string; email: string; name: string } | null | undefined } = { current: undefined }
  function Probe() {
    handle.current = useAccountScope()
    identity.current = useAuth().user
    return null
  }
  const landAt = opts?.landAt ?? ((path: string) => void landings.push(path))
  const utils = render(
    <AuthProvider>
      <AccountScopeProvider landAt={landAt}>
        <Probe />
        {opts?.children}
      </AccountScopeProvider>
    </AuthProvider>
  )
  return { handle, identity, utils }
}

async function waitForActive(handle: { current: AccountScopeValue | null }, id: string) {
  // Account setup waits for async auth; landing timeouts are asserted separately.
  await waitFor(
    () => {
      expect(handle.current?.activeWorkosUserId).toBe(id)
    },
    { timeout: 5000 }
  )
}

describe("AccountScope", () => {
  const originalLocation = window.location
  let reloadSpy: ReturnType<typeof vi.fn>
  let hrefValues: string[]

  beforeEach(() => {
    localStorage.clear()
    landings.length = 0
    window.__eagerAuthPromise = undefined
    installFetchStub()
    reloadSpy = vi.fn()
    hrefValues = []
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        pathname: "/",
        search: "",
        reload: reloadSpy,
        set href(v: string) {
          hrefValues.push(v)
        },
        get href() {
          return hrefValues[hrefValues.length - 1] ?? ""
        },
      } as unknown as Location,
    })
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    setStorageAccount(TEST_STORAGE_ACCOUNT)
    localStorage.clear()
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation })
    // Await deletion so a not-yet-dropped DB never bleeds into the next test.
    await Promise.all(
      ["threa", accountDbName("workos_A"), accountDbName("workos_B")].map(
        (name) =>
          new Promise<void>((resolve) => {
            const req = indexedDB.deleteDatabase(name)
            req.onsuccess = () => resolve()
            req.onerror = () => resolve()
            req.onblocked = () => resolve()
          })
      )
    )
  })

  it("should replace a stale landing when authoritative revalidation changes the account", async () => {
    setLastWorkspaceId("workos_A", "ws_a")
    setLastWorkspaceId("workos_B", "ws_b")
    const landAt = vi.fn((path: string) => (path === "/w/ws_b" ? new Promise<void>(() => {}) : undefined))
    const { handle, utils } = mountScopeTree({ landAt, children: <span data-testid="active-subtree">Ready</span> })
    await waitForActive(handle, "workos_A")
    await act(async () => {
      await handle.current!.switchAccount("workos_B")
    })
    await waitFor(() => expect(landAt).toHaveBeenCalledWith("/w/ws_b"))
    expect(utils.queryByTestId("active-subtree")).toBeNull()

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => meResponse("workos_A"))
    )
    await act(async () => {
      reportAccountMismatch()
    })
    await waitFor(() => expect(utils.getByTestId("active-subtree")).toBeVisible())
    expect(landAt.mock.calls).toEqual([["/w/ws_b"], ["/w/ws_a"]])
  })

  it("isolates db, query cache, and stores across an in-place switch (no reload)", async () => {
    const { handle } = mountScopeTree()
    await waitForActive(handle, "workos_A")

    const scope = handle.current!
    const dbA = scope.getDb()
    const qcA = scope.getQueryClient()
    await dbA.workspaces.put(WORKSPACE)
    qcA.setQueryData(QUERY_KEY, { hello: "from-A" })
    seedWorkspaceCache("workspace_A", {
      workspace: WORKSPACE,
      users: [],
      streams: [],
      memberships: [],
      dmPeers: [],
      personas: [],
      bots: [],
      unreadState: {
        id: "workspace_A",
        workspaceId: "workspace_A",
        unreadCounts: {},
        mentionCounts: {},
        activityCounts: {},
        unreadActivityCount: 0,
        unreadActivities: [],
        mutedStreamIds: [],
        _cachedAt: Date.now(),
      },
      userPreferences: {
        id: "workspace_A",
        workspaceId: "workspace_A",
        userId: "user_A",
        theme: "system",
        sendMode: "enter",
        _cachedAt: Date.now(),
      },
      metadata: {
        id: "workspace_A",
        workspaceId: "workspace_A",
        emojis: [],
        emojiWeights: {},
        commands: [],
        _cachedAt: Date.now(),
      },
    })
    expect(hasSeededWorkspaceCache("workspace_A")).toBe(true)

    // A live incoming-call ring must not survive an account switch — the store
    // is registered in flushModuleStoreCaches; this guards that registration.
    addIncomingCall({
      attemptId: "callinv_A",
      callId: "call_A",
      workspaceId: "workspace_A",
      streamId: "stream_A",
      inviterId: "user_A",
      inviterName: "A",
      mode: "video",
      expiresAtMs: Date.now() + 60_000,
    })
    expect(getIncomingCalls()).toHaveLength(1)

    // Same for the floating call surface's published geometry: it outlives the
    // remount, so a stale square would keep displacing B's rings.
    publishFloatingSurfaceGeometry({
      rect: { x: 676, y: 440, width: 340, height: 320 },
      protectedRects: [{ x: 684, y: 700, width: 324, height: 44 }],
    })
    expect(getFloatingSurfaceGeometry()).not.toBeNull()

    await act(async () => {
      await scope.switchAccount("workos_B")
    })
    await waitForActive(handle, "workos_B")

    // No page reload / location navigation happened.
    expect(reloadSpy).not.toHaveBeenCalled()
    expect(hrefValues).toEqual([])

    const scopeB = handle.current!
    expect(scopeB.activeWorkosUserId).toBe("workos_B")

    // Layer 1 — IndexedDB: B's db is empty; A's db is preserved (isolation,
    // not deletion); the two are physically distinct named databases.
    expect(await scopeB.getDb().workspaces.count()).toBe(0)
    expect(await dbA.workspaces.count()).toBe(1)
    expect(dbA.name).toBe(accountDbName("workos_A"))
    expect(scopeB.getDb().name).toBe(accountDbName("workos_B"))

    // Layer 2 — TanStack Query: B's client never sees A's cached entry.
    expect(scopeB.getQueryClient().getQueryData(QUERY_KEY)).toBeUndefined()
    expect(scopeB.getQueryClient()).not.toBe(qcA)

    // Layer 3 — module store cache: flushed on switch.
    expect(hasSeededWorkspaceCache("workspace_A")).toBe(false)
    expect(getIncomingCalls()).toHaveLength(0)
    expect(getFloatingSurfaceGeometry()).toBeNull()
  })

  it("should let the outgoing account's queued work settle before its credential moves", async () => {
    const { handle } = mountScopeTree()
    await waitForActive(handle, "workos_A")

    const steps: string[] = []
    let releaseSend: () => void = () => {}
    const queued = runAccountOwnedWork(async (fence) => {
      await new Promise<void>((resolve) => {
        releaseSend = resolve
      })
      steps.push(fence.isRetired() ? "queued work stopped" : "queued work continued")
    })

    let switched = false
    const switching = handle.current!.switchAccount("workos_B").then(() => {
      switched = true
    })
    await act(async () => {
      await Promise.resolve()
    })

    // The credential has not moved yet: the outgoing account's send is still
    // on the wire and the switch is waiting for it.
    const switchCalls = () =>
      vi.mocked(globalThis.fetch).mock.calls.filter(([url]) => String(url).endsWith("/api/accounts/switch")).length
    expect({ switchCalls: switchCalls(), switched }).toEqual({ switchCalls: 0, switched: false })

    await act(async () => {
      releaseSend()
      await queued
      await switching
    })

    expect(steps).toEqual(["queued work stopped"])
    expect(switchCalls()).toBe(1)
    await waitForActive(handle, "workos_B")
  })

  it("should retire the outgoing account when a revalidation reveals the browser moved on without this tab", async () => {
    // A tab suspended through another tab's switch: no broadcast reached it,
    // and it only learns from a refused request. The lifecycle must be the
    // same one an explicit switch runs — not a bare identity swap that leaves
    // the previous account's module snapshots in place.
    let activeId = "workos_A"
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith("/api/auth/me")) return meResponse(activeId)
        return { status: 404, ok: false, json: async () => ({}) } as unknown as Response
      })
    )

    const { handle } = mountScopeTree()
    await waitForActive(handle, "workos_A")

    const qcA = handle.current!.getQueryClient()
    const cancelSpy = vi.spyOn(qcA, "cancelQueries")
    qcA.setQueryData(QUERY_KEY, { hello: "from-A" })
    await handle.current!.getDb().workspaces.put(WORKSPACE)
    addIncomingCall({
      attemptId: "callinv_A",
      callId: "call_A",
      workspaceId: "workspace_A",
      streamId: "stream_A",
      inviterId: "user_A",
      inviterName: "A",
      mode: "video",
      expiresAtMs: Date.now() + 60_000,
    })

    activeId = "workos_B"
    await act(async () => {
      reportAccountMismatch()
      await Promise.resolve()
    })
    await waitForActive(handle, "workos_B")

    const scopeB = handle.current!
    expect(await scopeB.getDb().workspaces.count()).toBe(0)
    expect(scopeB.getQueryClient().getQueryData(QUERY_KEY)).toBeUndefined()
    expect(getIncomingCalls()).toHaveLength(0)
    expect(cancelSpy).toHaveBeenCalled()
  })

  it("should leave a newer retirement alone when a stale switch attempt fails", async () => {
    // Another tab flips this browser to C while this tab's switch to B is still
    // on the wire. When B's request finally fails, its retirement is no longer
    // the one in force: C is mounted and running, and a resume from the stale
    // attempt would tear C's subtree down for nothing.
    let rejectSwitch: (reason: Error) => void = () => {}
    let sessionId = "workos_A"
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.endsWith("/api/auth/me")) return meResponse(sessionId)
        return new Promise<Response>((_resolve, reject) => {
          rejectSwitch = reject
        })
      })
    )

    let mounts = 0
    function MountCounter() {
      useEffect(() => {
        mounts += 1
      }, [])
      return null
    }
    const { handle } = mountScopeTree({ children: <MountCounter /> })
    await waitForActive(handle, "workos_A")
    const mountsBefore = mounts

    let failure: unknown = null
    const switching = handle.current!.switchAccount("workos_B").catch((e: unknown) => {
      failure = e
    })

    const otherTab = new BroadcastChannel("threa-auth")
    sessionId = "workos_C"
    await act(async () => {
      otherTab.postMessage({ type: "switched", activeWorkosUserId: "workos_C" })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    otherTab.close()
    await waitForActive(handle, "workos_C")
    const mountsAfterAdoption = mounts

    await act(async () => {
      rejectSwitch(new Error("network down"))
      await switching
    })

    expect({
      active: handle.current?.activeWorkosUserId,
      error: String(failure),
      adoptionRemounts: mountsAfterAdoption - mountsBefore,
      // The stale attempt is not the retirement in force: C keeps running.
      staleAttemptRemounts: mounts - mountsAfterAdoption,
    }).toEqual({ active: "workos_C", error: "Error: network down", adoptionRemounts: 1, staleAttemptRemounts: 0 })
  })

  it("should resume draining the outgoing account's queue when a switch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/auth/me")) return meResponse("workos_A")
        throw new Error("network down")
      })
    )
    let mounts = 0
    function MountCounter() {
      useEffect(() => {
        mounts += 1
      }, [])
      return null
    }
    const { handle } = mountScopeTree({ children: <MountCounter /> })
    await waitForActive(handle, "workos_A")
    const mountsBefore = mounts

    let failure: unknown = null
    await act(async () => {
      await handle.current!.switchAccount("workos_B").catch((e: unknown) => {
        failure = e
      })
    })

    expect({
      active: handle.current?.activeWorkosUserId,
      error: String(failure),
      resumeRemounts: mounts - mountsBefore,
    }).toEqual({ active: "workos_A", error: "Error: network down", resumeRemounts: 1 })
  })

  it("should show the landing failure with a retry when the destination landing never settles", async () => {
    setLastWorkspaceId("workos_B", "ws_b")
    const landAt = vi.fn((path: string) => (path === "/w/ws_b" ? new Promise<void>(() => {}) : undefined))
    const { handle, utils } = mountScopeTree({ landAt, children: <span data-testid="active-subtree">Ready</span> })
    await waitForActive(handle, "workos_A")

    await act(async () => {
      await handle.current!.switchAccount("workos_B")
    })
    await waitFor(() => expect(utils.getByRole("button", { name: "Try again" })).toBeVisible(), { timeout: 8000 })

    expect({
      landings: landAt.mock.calls,
      subtreeShown: utils.queryByTestId("active-subtree") !== null,
    }).toEqual({ landings: [["/w/ws_b"]], subtreeShown: false })
  }, 15_000)

  it("should let the outgoing subtree's teardown write to its own database", async () => {
    // Unmount cleanups run under whatever the `db` proxy points at when they
    // fire. Moving the pointer while the outgoing subtree was still mounted put
    // its last writes — read state, draft flushes, upload bookkeeping — into the
    // account that replaced it. The handover drops the subtree first, so the
    // pointer only moves once there is nothing left to write.
    let teardownDbName: string | null = null
    function Departing() {
      useEffect(() => {
        return () => {
          teardownDbName = getActiveDb().name
        }
      }, [])
      return null
    }

    const { handle } = mountScopeTree({ children: <Departing /> })
    await waitForActive(handle, "workos_A")
    teardownDbName = null

    await act(async () => {
      await handle.current!.switchAccount("workos_B")
    })
    await waitForActive(handle, "workos_B")

    expect(teardownDbName).toBe(accountDbName("workos_A"))
  })
})
