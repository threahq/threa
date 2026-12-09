import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { useDebouncedUrlText } from "./use-debounced-url-text"

describe("useDebouncedUrlText", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("should keep keystrokes typed after a commit when its own URL echo arrives, and apply an external clear", () => {
    const onCommit = vi.fn()
    const { result, rerender } = renderHook(({ value }) => useDebouncedUrlText({ value, onCommit }), {
      initialProps: { value: "" },
    })

    act(() => result.current.setDraft("ab"))
    act(() => {
      vi.advanceTimersByTime(200)
    })
    act(() => result.current.setDraft("abc"))
    rerender({ value: "ab" })
    const afterEcho = result.current.draft
    rerender({ value: "" })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    expect({ afterEcho, afterClear: result.current.draft, commits: onCommit.mock.calls }).toEqual({
      afterEcho: "abc",
      afterClear: "",
      commits: [["ab"]],
    })
  })

  it("should commit through the latest callback when it changes while a debounce is pending", () => {
    const first = vi.fn()
    const latest = vi.fn()
    const { result, rerender } = renderHook(({ onCommit }) => useDebouncedUrlText({ value: "", onCommit }), {
      initialProps: { onCommit: first },
    })

    act(() => result.current.setDraft("ab"))
    rerender({ onCommit: latest })
    act(() => {
      vi.advanceTimersByTime(200)
    })

    expect({ first: first.mock.calls, latest: latest.mock.calls }).toEqual({ first: [], latest: [["ab"]] })
  })
})
