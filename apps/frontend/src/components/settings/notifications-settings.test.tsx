import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { Link, MemoryRouter, Route, Routes } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { PushTestDeviceProgress, PushTestProgress, PushTestResponse } from "@threahq/types"
import { act, fireEvent, render, screen, userEvent, within } from "@/test"
import { api } from "@/api/client"
import * as contextsModule from "@/contexts"
import * as pushHooksModule from "@/hooks/use-push-notifications"
import * as pauseControlsModule from "@/hooks/use-notification-pause-controls"
import * as pushActionsModule from "./push-actions-section"
import { NotificationsSettings } from "./notifications-settings"
import { SETTING_CHOICE_LABELS, settingDef } from "./settings-registry"

const WS = "ws_1"
const FIREFOX_ANDROID = "Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0"
const CHROME_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36"
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"

const push: { isSubscribed: boolean; permission: NotificationPermission } = {
  isSubscribed: true,
  permission: "granted",
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function mount({ permission = "granted" }: { permission?: NotificationPermission } = {}) {
  push.permission = permission
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { notificationLevel: "all" },
    updatePreference: vi.fn(),
    updatePreferences: vi.fn(),
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  push.isSubscribed = true
  vi.spyOn(pushHooksModule, "usePushNotifications").mockImplementation(
    () =>
      ({
        permission: push.permission,
        isSubscribed: push.isSubscribed,
        status: push.isSubscribed ? "subscribed" : "idle",
        error: null,
        optedOut: false,
        pushDisabledOnServer: false,
        requestPermission: vi.fn(),
        unsubscribe: vi.fn(),
        retry: vi.fn(),
      }) as unknown as ReturnType<typeof pushHooksModule.usePushNotifications>
  )
  vi.spyOn(pauseControlsModule, "useNotificationPauseControls").mockReturnValue({
    active: null,
    statusOnly: false,
    busy: false,
    pauseFor: vi.fn(),
    pauseUntilDate: vi.fn(),
    pauseUntilLocal: vi.fn(),
    resume: vi.fn(),
  } as unknown as ReturnType<typeof pauseControlsModule.useNotificationPauseControls>)
  vi.spyOn(pushActionsModule, "PushActionsSection").mockImplementation(() => <></>)
  const queryClient = new QueryClient()
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/w/${WS}/settings`]}>
        <contextsModule.SettingsProvider>
          <Link to="/w/ws_2/settings">Other workspace</Link>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<NotificationsSettings />} />
          </Routes>
        </contextsModule.SettingsProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const { rerender } = render(tree())
  return {
    setSubscribed(isSubscribed: boolean) {
      push.isSubscribed = isSubscribed
      rerender(tree())
    },
  }
}

function devicesResponse(
  devices: PushTestResponse["devices"],
  accepted = devices.filter((d) => d.outcome === "accepted").length
): PushTestResponse {
  return {
    testId: "push_del_x",
    attempted: devices.length,
    accepted,
    failed: devices.length - accepted,
    delivered: accepted,
    devices,
  }
}

describe("NotificationsSettings layout", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("pauses for the duration picked from the select", async () => {
    mount()
    const { pauseFor } = vi.mocked(pauseControlsModule.useNotificationPauseControls).mock.results[0]!.value
    await userEvent.click(screen.getByRole("combobox", { name: settingDef("pause").label }))
    await userEvent.click(await screen.findByRole("option", { name: "For 1 hour" }))
    expect(pauseFor).toHaveBeenCalledWith(expect.objectContaining({ id: "1h" }))
  })

  it("should save the notification level picked from its list", async () => {
    mount()
    const updatePreference = vi.mocked(contextsModule.usePreferences).mock.results[0]!.value.updatePreference
    await userEvent.click(screen.getByRole("radio", { name: SETTING_CHOICE_LABELS["notification-level"].mentions }))
    expect(updatePreference).toHaveBeenCalledWith("notificationLevel", "mentions")
  })

  it("should say this device once, in the label, and turn push off from its switch", async () => {
    mount()
    const row = document.getElementById("setting-push-device")!
    expect(within(row).queryByText("This device")).toBeNull()
    const toggle = within(row).getByRole("switch", { name: "Push on this device" })
    expect(toggle).toBeChecked()
    await userEvent.click(toggle)
    const { unsubscribe } = vi.mocked(pushHooksModule.usePushNotifications).mock.results.at(-1)!.value
    expect(unsubscribe).toHaveBeenCalled()
  })
})

describe("NotificationsSettings Send test", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe("with per-device results", () => {
    beforeEach(() => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(CHROME_MAC)
    })

    it("should list each device with its push-service outcome and mark this device", async () => {
      const thisDeviceKey = await pushHooksModule.getDeviceKey()
      const response: PushTestResponse = {
        testId: "push_del_1",
        attempted: 3,
        accepted: 1,
        failed: 2,
        // Differs from `accepted` so the summary proves which field drives it.
        delivered: 3,
        devices: [
          {
            subscriptionId: "sub_a",
            deviceKey: thisDeviceKey,
            userAgent: CHROME_MAC,
            outcome: "accepted",
            statusCode: 201,
          },
          {
            subscriptionId: "sub_b",
            deviceKey: "other_1",
            userAgent: FIREFOX_ANDROID,
            outcome: "registration_gone",
            statusCode: 410,
          },
          {
            subscriptionId: "sub_c",
            deviceKey: "other_2",
            userAgent: SAFARI_IPHONE,
            outcome: "unreachable",
            statusCode: 503,
          },
        ],
      }
      const post = vi.spyOn(api, "post").mockResolvedValue(response)
      mount()

      await userEvent.click(screen.getByRole("button", { name: "Send test" }))

      const rows = await screen.findAllByRole("listitem")
      expect(post).toHaveBeenCalledWith(`/api/workspaces/${WS}/push/test`)
      expect(rows.map((row) => row.textContent)).toEqual([
        "Chrome on macOSThis deviceAccepted by push service",
        "Firefox on AndroidRegistration expired — removed",
        "Safari on iPhoneCouldn't reach push service",
      ])
      expect(within(rows[0]!).getByText("This device")).toBeInTheDocument()
      // Replay masks text but would still record each row's structure and tone icon.
      expect(screen.getByRole("list").closest(".ph-no-capture")).toContainElement(
        screen.getByText("Accepted by push service on 1 of 3 devices.")
      )
      expect(screen.getByText("Accepted by push service on 1 of 3 devices.")).toBeInTheDocument()
      expect(document.body.textContent).not.toMatch(/delivered/i)
    })

    it("should ignore a test that completes after push was disabled", async () => {
      const pending = deferred<PushTestResponse>()
      vi.spyOn(api, "post").mockReturnValue(pending.promise)
      const view = mount()

      await userEvent.click(screen.getByRole("button", { name: "Send test" }))
      view.setSubscribed(false)
      pending.resolve(
        devicesResponse([
          {
            subscriptionId: "sub_a",
            deviceKey: "other_1",
            userAgent: FIREFOX_ANDROID,
            outcome: "accepted",
            statusCode: 201,
          },
        ])
      )
      await pending.promise
      view.setSubscribed(true)

      expect(screen.getByRole("button", { name: "Send test" })).toBeEnabled()
      expect(screen.queryByText(/Accepted by push service/)).not.toBeInTheDocument()
    })

    it("should not carry results or a pending test over to another workspace", async () => {
      const pending = deferred<PushTestResponse>()
      const post = vi
        .spyOn(api, "post")
        .mockResolvedValueOnce(
          devicesResponse([
            {
              subscriptionId: "sub_a",
              deviceKey: "other_1",
              userAgent: FIREFOX_ANDROID,
              outcome: "accepted",
              statusCode: 201,
            },
          ])
        )
        .mockReturnValueOnce(pending.promise)
      mount()

      await userEvent.click(screen.getByRole("button", { name: "Send test" }))
      await screen.findByText("Accepted by push service on 1 of 1 device.")
      await userEvent.click(screen.getByRole("button", { name: "Send test" }))
      await userEvent.click(screen.getByRole("link", { name: "Other workspace" }))
      pending.resolve(devicesResponse([]))
      await pending.promise

      expect(post).toHaveBeenLastCalledWith(`/api/workspaces/${WS}/push/test`)
      expect(screen.getByRole("button", { name: "Send test" })).toBeEnabled()
      expect(screen.queryByText(/Accepted by push service|No devices subscribed/)).not.toBeInTheDocument()
    })
  })
})

describe("NotificationsSettings Send test device reports", () => {
  const THIS_KEY = "this_key"
  const progressPath = `/api/workspaces/${WS}/push/test/push_del_t`

  function device(
    subscriptionId: string,
    userAgent: string,
    outcome: PushTestResponse["devices"][number]["outcome"],
    deviceKey = `key_${subscriptionId}`
  ): PushTestResponse["devices"][number] {
    const statusCode = { accepted: 201, rejected: 400, unreachable: 503, registration_gone: 410 }[outcome as string]
    return { subscriptionId, deviceKey, userAgent, outcome, statusCode: statusCode ?? null }
  }

  function testResponse(devices: PushTestResponse["devices"]): PushTestResponse {
    return {
      ...devicesResponse(devices),
      testId: "push_del_t",
      progress: { expiresAt: new Date(Date.now() + 600_000).toISOString() },
    }
  }

  function progress(
    devices: PushTestResponse["devices"],
    receipts: Record<string, Partial<PushTestDeviceProgress["receipt"]>>
  ): PushTestProgress {
    return {
      testId: "push_del_t",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      devices: devices.map((d) => ({
        ...d,
        receipt: { expected: true, stage: null, reason: null, ...receipts[d.subscriptionId] },
      })),
    }
  }

  async function flush(ms = 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  function rows() {
    return screen.queryAllByRole("listitem").map((row) => row.textContent)
  }

  async function sendTest() {
    fireEvent.click(screen.getByRole("button", { name: "Send test" }))
    await flush()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
    vi.spyOn(pushHooksModule, "getDeviceKey").mockResolvedValue(THIS_KEY)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("should follow a device from received to notification created and then stop polling", async () => {
    const devices = [device("sub_a", CHROME_MAC, "accepted", THIS_KEY)]
    vi.spyOn(api, "post").mockResolvedValue(testResponse(devices))
    const get = vi
      .spyOn(api, "get")
      .mockResolvedValueOnce(progress(devices, {}))
      .mockResolvedValueOnce(progress(devices, { sub_a: { stage: "received" } }))
      .mockResolvedValue(progress(devices, { sub_a: { stage: "notification_created" } }))
    mount()

    await sendTest()
    const waiting = rows()
    await flush(2_000)
    const received = rows()
    await flush(2_000)
    const created = rows()
    await flush(20_000)

    expect({ waiting, received, created, polls: get.mock.calls.length, path: get.mock.calls[0]![0] }).toEqual({
      waiting: ["Chrome on macOSThis deviceAccepted by push serviceWaiting for device report"],
      received: ["Chrome on macOSThis deviceAccepted by push serviceReceived by device"],
      created: ["Chrome on macOSThis deviceAccepted by push serviceNotification created"],
      polls: 3,
      path: progressPath,
    })
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
  })

  it("should call a device unconfirmed, not failed, once the 60 second window ends without a report", async () => {
    const devices = [device("sub_a", CHROME_MAC, "accepted"), device("sub_b", FIREFOX_ANDROID, "accepted")]
    vi.spyOn(api, "post").mockResolvedValue(testResponse(devices))
    const get = vi.spyOn(api, "get").mockResolvedValue(progress(devices, { sub_b: { stage: "received" } }))
    mount()

    await sendTest()
    await flush(59_000)
    const beforeDeadline = rows()
    await flush(1_000)
    const pollsAtClose = get.mock.calls.length
    await flush(30_000)

    expect({
      beforeDeadline,
      after: rows(),
      note: screen.getByRole("status").textContent,
      extraPolls: get.mock.calls.length - pollsAtClose,
    }).toEqual({
      beforeDeadline: [
        "Chrome on macOSAccepted by push serviceWaiting for device report",
        "Firefox on AndroidAccepted by push serviceReceived by device",
      ],
      after: [
        "Chrome on macOSAccepted by push serviceNot confirmed by device",
        "Firefox on AndroidAccepted by push serviceReceived, notification not confirmed",
      ],
      note: "A device that didn't report within a minute may still have shown the notification.",
      extraPolls: 0,
    })
    expect(document.body.textContent).not.toMatch(/failed/i)
  })

  describe("when the page was suspended past the window", () => {
    const devices = [device("sub_a", CHROME_MAC, "accepted")]
    const SUSPENDED_MS = 70_000

    function catchUpOptions(calls: ReadonlyArray<ReadonlyArray<unknown>>) {
      const options = calls.at(-1)?.[1] as { timeoutMs?: number; signal?: AbortSignal } | undefined
      return { timeoutMs: options?.timeoutMs, aborted: options?.signal?.aborted }
    }

    it("should read once more on resume and show the stage recorded while the page was frozen", async () => {
      vi.spyOn(api, "post").mockResolvedValue(testResponse(devices))
      const get = vi
        .spyOn(api, "get")
        .mockResolvedValueOnce(progress(devices, {}))
        .mockResolvedValue(progress(devices, { sub_a: { stage: "notification_created" } }))
      mount()

      await sendTest()
      const beforeSuspension = rows()
      // Frozen: the wall clock runs on, the pending poll timer does not.
      vi.setSystemTime(Date.now() + SUSPENDED_MS)
      await flush(2_000)
      const resumed = { rows: rows(), polls: get.mock.calls.length, catchUp: catchUpOptions(get.mock.calls) }
      await flush(30_000)

      expect({
        beforeSuspension,
        resumed,
        pollsLater: get.mock.calls.length,
        note: screen.queryByRole("status"),
      }).toEqual({
        beforeSuspension: ["Chrome on macOSAccepted by push serviceWaiting for device report"],
        resumed: {
          rows: ["Chrome on macOSAccepted by push serviceNotification created"],
          polls: 2,
          catchUp: { timeoutMs: 5_000, aborted: false },
        },
        pollsLater: 2,
        note: null,
      })
    })
  })

  it("should not let a late report from a previous test overwrite the current one", async () => {
    const devices = [device("sub_a", CHROME_MAC, "accepted")]
    const staleReport = deferred<PushTestProgress>()
    vi.spyOn(api, "post").mockResolvedValue(testResponse(devices))
    vi.spyOn(api, "get")
      .mockReturnValueOnce(staleReport.promise)
      .mockResolvedValue(progress(devices, { sub_a: { stage: "received" } }))
    mount()

    await sendTest()
    await sendTest()
    staleReport.resolve(progress(devices, { sub_a: { stage: "creation_failed" } }))
    await flush()

    expect(rows()).toEqual(["Chrome on macOSAccepted by push serviceReceived by device"])
  })

  it("should stop polling when push is disabled or the workspace changes", async () => {
    const devices = [device("sub_a", CHROME_MAC, "accepted")]
    vi.spyOn(api, "post").mockResolvedValue(testResponse(devices))
    const get = vi.spyOn(api, "get").mockResolvedValue(progress(devices, {}))
    const view = mount()

    await sendTest()
    view.setSubscribed(false)
    const afterDisable = get.mock.calls.length
    await flush(10_000)
    const disabledPolls = get.mock.calls.length - afterDisable

    view.setSubscribed(true)
    await sendTest()
    fireEvent.click(screen.getByRole("link", { name: "Other workspace" }))
    const afterSwitch = get.mock.calls.length
    await flush(10_000)

    expect({ disabledPolls, switchedPolls: get.mock.calls.length - afterSwitch }).toEqual({
      disabledPolls: 0,
      switchedPolls: 0,
    })
  })
})
