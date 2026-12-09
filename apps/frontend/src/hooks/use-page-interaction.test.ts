import { describe, it, expect } from "vitest"
import { renderHook } from "@testing-library/react"
import { usePageInteraction } from "./use-page-interaction"

describe("usePageInteraction", () => {
  it("should not count a programmatic scroll as interaction, but should count wheel", () => {
    const { result } = renderHook(() => usePageInteraction())

    window.dispatchEvent(new Event("scroll"))
    document.dispatchEvent(new Event("scroll"))
    const afterScroll = result.current.getLastInteractionAt()
    window.dispatchEvent(new WheelEvent("wheel"))

    expect({ afterScroll, countsWheel: result.current.getLastInteractionAt() > 0 }).toEqual({
      afterScroll: 0,
      countsWheel: true,
    })
  })
})
