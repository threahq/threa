import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { WorkspaceSettings } from "@threahq/types"
import { workspaceSettingsApi } from "@/api"
import { db, type StoredWorkspaceSettings } from "@/db"
import { readWorkspaceSettings } from "@/stores/workspace-store"
import { seedWorkspaceSettings } from "@/test/workspace-rows"
import { useWorkspaceSettingMutation } from "./use-workspace-setting-mutation"

async function readSettings(): Promise<Partial<StoredWorkspaceSettings>> {
  return (await readWorkspaceSettings("ws_1")) ?? {}
}

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}

describe("useWorkspaceSettingMutation", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    await db.workspaceMetadata.clear()
  })

  it("writes the key optimistically", async () => {
    const queryClient = new QueryClient()
    await seedWorkspaceSettings("ws_1", { billingTimezone: "UTC" })
    vi.spyOn(workspaceSettingsApi, "update").mockReturnValue(new Promise(() => {}))

    const { result } = renderHook(() => useWorkspaceSettingMutation("ws_1", "billingTimezone", "failed"), {
      wrapper: wrapper(queryClient),
    })
    result.current.mutate("Asia/Tokyo")

    await waitFor(async () => expect((await readSettings()).billingTimezone).toBe("Asia/Tokyo"))
  })

  it("rolls back only its own key when a sibling setting changed mid-flight", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    await seedWorkspaceSettings("ws_1", { billingTimezone: "UTC", maxPendingFollowUps: 10 })
    // Held open so the sibling's change can land while this save is in flight.
    let fail: (e: Error) => void = () => {}
    vi.spyOn(workspaceSettingsApi, "update").mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject
      })
    )

    const { result } = renderHook(() => useWorkspaceSettingMutation("ws_1", "billingTimezone", "failed"), {
      wrapper: wrapper(queryClient),
    })
    result.current.mutate("Asia/Tokyo")
    await waitFor(async () => expect((await readSettings()).billingTimezone).toBe("Asia/Tokyo"))

    // A concurrent admin's edit to a different key lands while our save is in flight.
    await seedWorkspaceSettings("ws_1", { billingTimezone: "Asia/Tokyo", maxPendingFollowUps: 25 })
    fail(new Error("nope"))

    await waitFor(async () => expect((await readSettings()).billingTimezone).toBe("UTC"))
    // A whole-object restore would have dragged this back to 10.
    expect((await readSettings()).maxPendingFollowUps).toBe(25)
  })

  it("takes only its own key from the response, leaving a sibling's in-flight value alone", async () => {
    const queryClient = new QueryClient()
    // The server's view is authoritative for committed state, but a sibling
    // mutation still in flight is not in it yet.
    vi.spyOn(workspaceSettingsApi, "update").mockResolvedValue({
      billingTimezone: "Asia/Tokyo",
      maxPendingFollowUps: 10,
    } as WorkspaceSettings)

    const { result } = renderHook(() => useWorkspaceSettingMutation("ws_1", "billingTimezone", "failed"), {
      wrapper: wrapper(queryClient),
    })
    await seedWorkspaceSettings("ws_1", { billingTimezone: "UTC", maxPendingFollowUps: 25 })
    result.current.mutate("Asia/Tokyo")

    await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    expect(await readSettings()).toMatchObject({ billingTimezone: "Asia/Tokyo", maxPendingFollowUps: 25 })
  })

  it("keeps a queued save's value when an earlier save settles first", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    await seedWorkspaceSettings("ws_1", { userStatusPresets: [] })
    const responses: Array<(settings: WorkspaceSettings) => void> = []
    vi.spyOn(workspaceSettingsApi, "update").mockImplementation(() => new Promise((resolve) => responses.push(resolve)))
    const first = [{ id: "a" }] as unknown as WorkspaceSettings["userStatusPresets"]
    const second = [{ id: "b" }] as unknown as WorkspaceSettings["userStatusPresets"]

    const { result } = renderHook(() => useWorkspaceSettingMutation("ws_1", "userStatusPresets", "failed"), {
      wrapper: wrapper(queryClient),
    })
    result.current.mutate(first)
    result.current.mutate(second)
    await waitFor(async () => expect((await readSettings()).userStatusPresets).toEqual(second))

    responses[0]({ userStatusPresets: first } as WorkspaceSettings)
    await waitFor(() => expect(responses).toHaveLength(2))
    expect((await readSettings()).userStatusPresets).toEqual(second)

    responses[1]({ userStatusPresets: second } as WorkspaceSettings)
    await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    expect((await readSettings()).userStatusPresets).toEqual(second)
  })

  it("runs the caller's onError after rolling the stored value back", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    await seedWorkspaceSettings("ws_1", { maxPendingFollowUps: 10 })
    vi.spyOn(workspaceSettingsApi, "update").mockRejectedValue(new Error("nope"))
    let storedAtOnError: number | undefined
    const onError = vi.fn(async () => {
      storedAtOnError = (await readSettings()).maxPendingFollowUps
    })

    const { result } = renderHook(
      () => useWorkspaceSettingMutation("ws_1", "maxPendingFollowUps", "failed", { onError }),
      { wrapper: wrapper(queryClient) }
    )
    result.current.mutate(25)

    await waitFor(() => expect(storedAtOnError).toBe(10))
  })
})
