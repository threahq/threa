import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import * as contextsModule from "@/contexts"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as authModule from "@/auth"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { PrivacySettings } from "./privacy-settings"
import { settingDef } from "./settings-registry"

const updatePreference = vi.fn()
const IN_PLACE = { errorShownInPlace: true }

function mount(
  consent: "unset" | "granted" | "denied",
  analytics: object | null = { posthogToken: "tok", posthogHost: "https://eu.example.com" },
  shareDeviceWithAgents?: boolean
) {
  vi.spyOn(authModule, "useAuth").mockReturnValue({ user: null } as unknown as ReturnType<typeof authModule.useAuth>)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([])
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { analyticsConsent: consent, shareDeviceWithAgents },
    updatePreference,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(useWorkspacesModule, "useWorkspaceBootstrap").mockReturnValue({
    data: { analytics },
  } as unknown as ReturnType<typeof useWorkspacesModule.useWorkspaceBootstrap>)
  return render(
    <MemoryRouter initialEntries={["/w/ws_1"]}>
      <Routes>
        <Route path="/w/:workspaceId" element={<PrivacySettings />} />
      </Routes>
    </MemoryRouter>
  )
}

describe("PrivacySettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    updatePreference.mockReset()
    updatePreference.mockResolvedValue(undefined)
  })

  it("keeps a locked switch in the Tab order with its reason, and ignores pressing it", async () => {
    const user = userEvent.setup()
    mount("denied")

    const recording = screen.getByRole("switch", { name: /record my sessions/i })
    recording.focus()
    await user.keyboard(" ")
    await user.click(recording)

    expect({
      focused: document.activeElement === recording,
      disabled: recording.getAttribute("aria-disabled"),
      checked: recording.getAttribute("aria-checked"),
      writes: updatePreference.mock.calls,
    }).toEqual({ focused: true, disabled: "true", checked: "false", writes: [] })
    expect(recording).toHaveAccessibleDescription(
      expect.stringContaining("Turn on crash reports and usage data first.")
    )
  })

  it("should write denied when switched off", async () => {
    mount("granted")

    await userEvent.click(screen.getByRole("switch", { name: /crash reports and usage data/i }))

    expect(updatePreference).toHaveBeenCalledWith("analyticsConsent", "denied", IN_PLACE)
  })

  it("shows a failed save under the switch that failed, not in a toast, and clears it on the next try", async () => {
    updatePreference.mockRejectedValueOnce(new Error("nope"))
    const toastError = vi.spyOn(toast, "error")
    mount("unset")
    const crash = screen.getByRole("switch", { name: /crash reports and usage data/i })

    await userEvent.click(crash)
    const alert = screen.getByRole("alert")
    const failed = {
      text: alert.textContent,
      row: alert.closest("[data-setting]")?.getAttribute("data-setting"),
      describesSwitch: crash.getAttribute("aria-describedby")?.split(" ").includes(alert.id),
      toasts: toastError.mock.calls.length,
      inPlace: updatePreference.mock.calls[0]?.[2],
    }
    await userEvent.click(crash)

    expect({ failed, afterRetry: screen.queryByRole("alert") }).toEqual({
      failed: {
        text: "Couldn't save. Try again.",
        row: "crash-reports",
        describesSwitch: true,
        toasts: 0,
        inPlace: IN_PLACE,
      },
      afterRetry: null,
    })
  })

  describe("device sharing", () => {
    const deviceSwitch = () => screen.getByRole("switch", { name: settingDef("device-sharing").label })

    it("should write false when switched off", async () => {
      mount("unset")
      await userEvent.click(deviceSwitch())
      expect(updatePreference).toHaveBeenCalledWith("shareDeviceWithAgents", false, IN_PLACE)
    })
  })
})
