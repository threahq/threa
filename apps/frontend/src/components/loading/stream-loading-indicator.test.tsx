import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, act } from "@testing-library/react"
import { StreamLoadingIndicator } from "./stream-loading-indicator"

describe("StreamLoadingIndicator", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("should show indicator after 200ms delay when loading", () => {
    render(<StreamLoadingIndicator isLoading={true} />)

    expect(screen.queryByTestId("stream-loading-indicator")).not.toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(200)
    })

    expect(screen.getByTestId("stream-loading-indicator")).toBeInTheDocument()
  })

  it("should not show indicator if loading completes before 200ms", () => {
    const { rerender } = render(<StreamLoadingIndicator isLoading={true} />)

    act(() => {
      vi.advanceTimersByTime(100)
    })

    expect(screen.queryByTestId("stream-loading-indicator")).not.toBeInTheDocument()

    rerender(<StreamLoadingIndicator isLoading={false} />)

    act(() => {
      vi.advanceTimersByTime(200)
    })

    expect(screen.queryByTestId("stream-loading-indicator")).not.toBeInTheDocument()
  })

  it("should restart delay timer when loading restarts", () => {
    const { rerender } = render(<StreamLoadingIndicator isLoading={true} />)

    act(() => {
      vi.advanceTimersByTime(150)
    })

    rerender(<StreamLoadingIndicator isLoading={false} />)

    rerender(<StreamLoadingIndicator isLoading={true} />)

    act(() => {
      vi.advanceTimersByTime(150)
    })

    expect(screen.queryByTestId("stream-loading-indicator")).not.toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(50)
    })

    expect(screen.getByTestId("stream-loading-indicator")).toBeInTheDocument()
  })
})
