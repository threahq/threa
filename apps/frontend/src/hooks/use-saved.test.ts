import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { createElement, type ReactNode } from "react"
import type { SavedMessageView } from "@threahq/types"
import { db } from "@/db"
import { getActiveDb, setActiveDb, ThreaDatabase } from "@/db/database"
import { bumpAccountGeneration } from "@/db/event-writes"
import * as contextsModule from "@/contexts"
import * as syncEngineModule from "@/sync/sync-engine"
import { resetWorkspaceTableRegistry } from "@/stores/workspace-table-registry"
import { persistSavedRows, replaceSavedPage, savedKeys, useSavedForMessage, useSavedList } from "./use-saved"

const WORKSPACE_ID = "ws_test"

function makeView(overrides: Partial<SavedMessageView> & { id: string; messageId: string }): SavedMessageView {
  const now = new Date().toISOString()
  return {
    workspaceId: WORKSPACE_ID,
    userId: "usr_me",
    streamId: "stream_1",
    conversationId: null,
    status: "saved",
    title: null,
    note: null,
    remindAt: null,
    reminderSentAt: null,
    savedAt: now,
    statusChangedAt: now,
    message: null,
    unavailableReason: null,
    ...overrides,
  }
}

describe("replaceSavedPage", () => {
  beforeEach(async () => {
    await db.savedMessages.clear()
  })

  it("deletes cached rows that are missing from the server response", async () => {
    const fetchStartedAt = Date.now()
    // Seed a row that was cached before the fetch started (i.e. the server's
    // view of it should win).
    await db.savedMessages.put({
      id: "saved_stale",
      workspaceId: WORKSPACE_ID,
      userId: "usr_me",
      messageId: "msg_stale",
      streamId: "stream_1",
      conversationId: null,
      status: "saved",
      title: null,
      note: null,
      remindAt: null,
      reminderSentAt: null,
      savedAt: new Date().toISOString(),
      statusChangedAt: new Date().toISOString(),
      message: null,
      unavailableReason: null,
      _savedAtMs: Date.now() - 60_000,
      _statusChangedAtMs: Date.now() - 60_000,
      _reminderFiredAtMs: 0,
      _cachedAt: fetchStartedAt - 1_000,
    })

    await replaceSavedPage(WORKSPACE_ID, "saved", [], fetchStartedAt, false)

    const remaining = await db.savedMessages.toArray()
    expect(remaining).toEqual([])
  })

  it("preserves rows written after fetchStartedAt (concurrent socket writes)", async () => {
    const fetchStartedAt = Date.now()
    // Simulate a socket write that lands while the list fetch is in flight.
    await db.savedMessages.put({
      id: "saved_concurrent",
      workspaceId: WORKSPACE_ID,
      userId: "usr_me",
      messageId: "msg_concurrent",
      streamId: "stream_1",
      conversationId: null,
      status: "saved",
      title: null,
      note: null,
      remindAt: null,
      reminderSentAt: null,
      savedAt: new Date().toISOString(),
      statusChangedAt: new Date().toISOString(),
      message: null,
      unavailableReason: null,
      _savedAtMs: Date.now(),
      _statusChangedAtMs: Date.now(),
      _reminderFiredAtMs: 0,
      _cachedAt: fetchStartedAt + 10,
    })

    await replaceSavedPage(WORKSPACE_ID, "saved", [], fetchStartedAt, false)

    const remaining = await db.savedMessages.toArray()
    expect(remaining.map((r) => r.id)).toEqual(["saved_concurrent"])
  })

  it("skips deletion entirely when the server has more pages (hasMore=true)", async () => {
    const fetchStartedAt = Date.now()
    // A row already cached from a previous page-2 fetch — must survive even
    // though it's absent from the page-1 response.
    await db.savedMessages.put({
      id: "saved_page2",
      workspaceId: WORKSPACE_ID,
      userId: "usr_me",
      messageId: "msg_page2",
      streamId: "stream_1",
      conversationId: null,
      status: "saved",
      title: null,
      note: null,
      remindAt: null,
      reminderSentAt: null,
      savedAt: new Date().toISOString(),
      statusChangedAt: new Date().toISOString(),
      message: null,
      unavailableReason: null,
      _savedAtMs: Date.now() - 120_000,
      _statusChangedAtMs: Date.now() - 120_000,
      _reminderFiredAtMs: 0,
      _cachedAt: fetchStartedAt - 1_000,
    })

    await replaceSavedPage(
      WORKSPACE_ID,
      "saved",
      [makeView({ id: "saved_page1", messageId: "msg_page1" })],
      fetchStartedAt,
      true
    )

    const remaining = await db.savedMessages.toArray()
    expect(remaining.map((r) => r.id).sort()).toEqual(["saved_page1", "saved_page2"])
  })
})

describe("useSavedList refetchOnReconnect (sync mode gate)", () => {
  let listFn: ReturnType<typeof vi.fn>

  beforeEach(async () => {
    vi.restoreAllMocks()
    onlineManager.setOnline(true)
    await db.savedMessages.clear()
    listFn = vi.fn().mockResolvedValue({ saved: [], nextCursor: null })
    vi.spyOn(contextsModule, "useSavedService").mockReturnValue({
      list: listFn,
    } as unknown as contextsModule.SavedService)
  })

  function mockEngine(present: boolean) {
    vi.spyOn(syncEngineModule, "useOptionalSyncEngine").mockReturnValue(
      present ? ({} as unknown as syncEngineModule.SyncEngine) : null
    )
  }

  it("does not persist a delayed account A response after switching to account B", async () => {
    mockEngine(true)
    const accountA = getActiveDb()
    const accountB = new ThreaDatabase(`threa_test_saved_account_b_${Date.now()}`)
    let resolveList: ((value: { saved: SavedMessageView[]; nextCursor: null }) => void) | undefined
    listFn.mockImplementationOnce(
      () => new Promise<{ saved: SavedMessageView[]; nextCursor: null }>((resolve) => (resolveList = resolve))
    )
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children)
    renderHook(() => useSavedList(WORKSPACE_ID, "saved"), { wrapper })

    try {
      await waitFor(() => expect(resolveList).toBeDefined())
      bumpAccountGeneration()
      setActiveDb(accountB)
      resolveList!({ saved: [makeView({ id: "saved_account_a", messageId: "msg_account_a" })], nextCursor: null })
      await waitFor(() =>
        expect(queryClient.getQueryState(savedKeys.list(WORKSPACE_ID, "saved"))?.status).toBe("success")
      )

      expect({
        accountA: await accountA.savedMessages.get("saved_account_a"),
        accountB: await accountB.savedMessages.get("saved_account_a"),
      }).toEqual({ accountA: undefined, accountB: undefined })
    } finally {
      setActiveDb(accountA)
      bumpAccountGeneration()
      queryClient.clear()
      accountB.close()
      await accountB.delete()
    }
  })
})

describe("persistSavedRows -> _reminderFiredAtMs", () => {
  beforeEach(async () => {
    await db.savedMessages.clear()
  })

  it("index-backed count returns only rows with fired reminders", async () => {
    const firedAt = "2026-04-17T09:00:00.000Z"
    await persistSavedRows(WORKSPACE_ID, [
      makeView({ id: "saved_a", messageId: "msg_a" }),
      makeView({ id: "saved_b", messageId: "msg_b", remindAt: "2030-01-01T00:00:00.000Z" }),
      makeView({
        id: "saved_c",
        messageId: "msg_c",
        remindAt: firedAt,
        reminderSentAt: firedAt,
      }),
    ])

    const count = await db.savedMessages
      .where("[workspaceId+status+_reminderFiredAtMs]")
      .between([WORKSPACE_ID, "saved", 1], [WORKSPACE_ID, "saved", Infinity], true, true)
      .count()

    expect(count).toBe(1)
  })
})

describe("useSavedForMessage", () => {
  beforeEach(async () => {
    resetWorkspaceTableRegistry()
    await db.savedMessages.clear()
  })

  afterEach(() => {
    resetWorkspaceTableRegistry()
  })

  function renderRow(workspaceId: string, messageId: string | null) {
    let renders = 0
    const hook = renderHook(() => {
      renders += 1
      return useSavedForMessage(workspaceId, messageId)
    })
    return { hook, renders: () => renders }
  }

  it("should not answer for another workspace's saved copy of the same message", async () => {
    await persistSavedRows("ws_other", [
      makeView({ id: "saved_other", messageId: "msg_shared", workspaceId: "ws_other" }),
    ])
    const inOther = renderRow("ws_other", "msg_shared")
    const inThis = renderRow(WORKSPACE_ID, "msg_shared")

    await waitFor(() => expect(inOther.hook.result.current?.id).toBe("saved_other"))
    expect(inThis.hook.result.current).toBeNull()
  })
})
