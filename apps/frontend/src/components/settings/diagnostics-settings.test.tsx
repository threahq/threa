import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import * as contextsModule from "@/contexts"
import * as perfApiModule from "@/api/perf-diagnostics"
import * as diagnosticsModule from "@/lib/connectivity-diagnostics/facade"
import { NO_CAPTURE, PerfCapture, armPerfCapture, resetPerfArming, setPerfConsentArmed } from "@/lib/perf/capture"
import { DiagnosticsSettings } from "./diagnostics-settings"

const updatePreference = vi.fn()

function mountSettings(optIn: boolean) {
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { performanceDiagnosticsOptIn: optIn },
    updatePreference,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  return render(
    <MemoryRouter initialEntries={["/w/ws_1"]}>
      <Routes>
        <Route path="/w/:workspaceId" element={<DiagnosticsSettings />} />
      </Routes>
    </MemoryRouter>
  )
}

function armWithSamples(count: number): PerfCapture {
  const capture = new PerfCapture()
  for (let i = 0; i < count; i++) capture.mark("liveQuery.rerun", i)
  armPerfCapture(capture)
  setPerfConsentArmed(true)
  return capture
}

function markedValues(capture: PerfCapture) {
  return capture
    .snapshot()
    .filter((sample) => sample.name === "liveQuery.rerun" && sample.value !== undefined)
    .map((sample) => sample.value)
}

function clickDiscardingStraySamples(capture: PerfCapture, button: HTMLElement) {
  capture.clear()
  fireEvent.click(button)
}

describe("DiagnosticsSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    updatePreference.mockReset()
    updatePreference.mockResolvedValue(undefined)
    armPerfCapture(new PerfCapture())
    resetPerfArming()
  })

  afterEach(() => {
    resetPerfArming()
    armPerfCapture(NO_CAPTURE)
  })

  it("clears the buffer and persists the opt-out when the toggle goes off", async () => {
    const capture = armWithSamples(3)
    mountSettings(true)

    await userEvent.click(screen.getByRole("switch", { name: /performance diagnostics/i }))

    expect({
      samples: markedValues(capture),
      written: updatePreference.mock.calls,
    }).toEqual({ samples: [], written: [["performanceDiagnosticsOptIn", false, { errorShownInPlace: true }]] })
  })

  it("should acknowledge only the performance samples included in the upload", async () => {
    const capture = armWithSamples(1)
    let acknowledgeUpload!: (value: { id: string }) => void
    vi.spyOn(perfApiModule, "sendPerfCapture").mockImplementation(
      () =>
        new Promise((resolve) => {
          acknowledgeUpload = resolve
        })
    )
    mountSettings(true)

    await userEvent.click(screen.getByRole("button", { name: /send diagnostics/i }))
    await waitFor(() => expect(acknowledgeUpload).toBeTypeOf("function"))
    capture.mark("liveQuery.rerun", 99)
    acknowledgeUpload({ id: "perfcap_1" })

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /send diagnostics/i }).querySelector(".lucide-check")).toBeTruthy()
    )
    expect(markedValues(capture)).toEqual([99])
  })

  it("should preserve samples recorded while an empty performance snapshot flushes connectivity", async () => {
    const capture = armWithSamples(0)
    const send = vi.spyOn(perfApiModule, "sendPerfCapture")
    let finishFlush!: (delivered: boolean) => void
    vi.spyOn(diagnosticsModule, "flushConnectivityDiagnostics").mockImplementation(
      () =>
        new Promise((resolve) => {
          finishFlush = resolve
        })
    )
    mountSettings(true)

    clickDiscardingStraySamples(capture, screen.getByRole("button", { name: /send diagnostics/i }))
    await waitFor(() => expect(finishFlush).toBeTypeOf("function"))
    capture.mark("liveQuery.rerun", 42)
    finishFlush(true)

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /send diagnostics/i }).querySelector(".lucide-check")).toBeTruthy()
    )
    expect({ sends: send.mock.calls.length, samples: markedValues(capture) }).toEqual({
      sends: 0,
      samples: [42],
    })
  })
})

describe("DiagnosticsSettings under dev-only arming", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    updatePreference.mockReset()
    updatePreference.mockResolvedValue(undefined)
    armPerfCapture(new PerfCapture())
    resetPerfArming()
  })

  it("refuses to send when capture is armed for local development only", () => {
    const capture = new PerfCapture()
    capture.mark("liveQuery.rerun", 1)
    armPerfCapture(capture)
    mountSettings(true)

    expect(screen.getByRole("button", { name: /send diagnostics/i })).toBeDisabled()
  })
})
