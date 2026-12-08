import { describe, expect, it } from "vitest"
import { ASIDE_DISMISS_HEIGHT, nearestAsideDetent } from "./aside-mobile-snap"

const VIEWPORT = 800

describe("aside mobile snap", () => {
  it("settles on the nearest detent when the drag stops", () => {
    expect(nearestAsideDetent(80, 0, VIEWPORT)).toBe("closed")
    expect(nearestAsideDetent(340, 0, VIEWPORT)).toBe("peek")
    expect(nearestAsideDetent(700, 0, VIEWPORT)).toBe("full")
  })

  it("advances a detent on a flick, in the flick's direction", () => {
    // Barely off the peek, flicked up — the pull counts even though the pointer
    // never travelled to fullscreen.
    expect(nearestAsideDetent(380, 1.2, VIEWPORT)).toBe("full")
    expect(nearestAsideDetent(340, -1.2, VIEWPORT)).toBe("closed")
  })

  it("dismisses when the sheet is dragged to the floor — an aside is left, not parked", () => {
    expect(nearestAsideDetent(ASIDE_DISMISS_HEIGHT, 0, VIEWPORT)).toBe("closed")
  })
})
