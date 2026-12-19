import { describe, expect, it, beforeEach, afterEach, vi } from "vitest"
import { act } from "@testing-library/react"
import { render, screen } from "@/test"
import { ConnectionStatus } from "./connection-status"
import * as contextsModule from "@/contexts"
import type { CoordinatedPhase, SocketStatus } from "@/contexts"
import * as pageActivityModule from "@/hooks/use-page-activity"

const mockState = {
  phase: "ready" as CoordinatedPhase,
  socketStatus: "connected" as SocketStatus,
  online: true,
  visible: true,
}

describe("ConnectionStatus", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockState.phase = "ready"
    mockState.socketStatus = "connected"
    mockState.online = true
    mockState.visible = true
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      value: true,
    })
    vi.spyOn(contextsModule, "useCoordinatedLoading").mockImplementation((select) =>
      select({ phase: mockState.phase } as Parameters<typeof select>[0])
    )
    vi.spyOn(contextsModule, "useSocketStatus").mockImplementation(
      () => mockState.socketStatus as unknown as ReturnType<typeof contextsModule.useSocketStatus>
    )
    vi.spyOn(pageActivityModule, "usePageActivity").mockImplementation(
      () =>
        ({
          isVisible: mockState.visible,
          isFocused: true,
          isActive: mockState.visible,
        }) as unknown as ReturnType<typeof pageActivityModule.usePageActivity>
    )
  })

  describe("with fake timers", () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it("renders the offline pill once the unstable state has persisted", () => {
      mockState.socketStatus = "disconnected"
      Object.defineProperty(window.navigator, "onLine", {
        configurable: true,
        value: false,
      })

      render(<ConnectionStatus />)
      expect(screen.queryByText("Offline")).not.toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(3000)
      })

      expect(screen.getByText("Offline")).toBeInTheDocument()
    })

    it("should offer retry on the startup skeleton and clear the notice when connected", () => {
      const retryConnection = vi.fn()
      vi.spyOn(contextsModule, "useRetrySocketConnection").mockReturnValue(retryConnection)
      mockState.phase = "skeleton"
      mockState.socketStatus = "disconnected"
      const { rerender } = render(<ConnectionStatus />)
      expect(screen.queryByRole("status")).not.toBeInTheDocument()

      act(() => vi.advanceTimersByTime(3000))

      expect(screen.getByRole("status")).toHaveTextContent("Can’t connect to this workspace")
      act(() => screen.getByRole("button", { name: "Try again" }).click())
      expect(retryConnection).toHaveBeenCalledOnce()

      mockState.socketStatus = "connected"
      rerender(<ConnectionStatus />)
      expect(screen.queryByRole("status")).not.toBeInTheDocument()
    })

    it("does not re-arm the delay when flipping between unstable subtypes", () => {
      mockState.socketStatus = "reconnecting"
      const { rerender } = render(<ConnectionStatus />)

      act(() => {
        vi.advanceTimersByTime(2000)
      })

      mockState.socketStatus = "disconnected"
      rerender(<ConnectionStatus />)

      act(() => {
        vi.advanceTimersByTime(1500)
      })

      expect(screen.getByRole("status")).toHaveTextContent("Can’t connect to this workspace.")
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled()
    })
  })
})
