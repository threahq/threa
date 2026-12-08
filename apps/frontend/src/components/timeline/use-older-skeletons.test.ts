import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import {
  OLDER_SKELETON_APPEAR_DELAY_MS,
  OLDER_SKELETON_SETTLE_GRACE_MS,
  useOlderSkeletons,
} from "./use-older-skeletons"

describe("useOlderSkeletons", () => {
  type Props = { oldestEventId: string | null; isFetchingOlder: boolean }

  function render(initial: Props) {
    return renderHook((props: Props) => useOlderSkeletons({ ...props, enabled: true }).showSkeletons, {
      initialProps: initial,
    })
  }

  function advance(ms: number) {
    act(() => {
      vi.advanceTimersByTime(ms)
    })
  }

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it("never shows skeletons when the fetch settles empty before the appear delay", () => {
    // The final older page is empty and answers fast: the tracker stays armed
    // through the settle grace, and the appear delay must not fire in it.
    const hook = render({ oldestEventId: "evt_1", isFetchingOlder: true })
    advance(OLDER_SKELETON_APPEAR_DELAY_MS / 3)
    hook.rerender({ oldestEventId: "evt_1", isFetchingOlder: false })

    const seen: boolean[] = []
    for (let elapsed = 0; elapsed <= OLDER_SKELETON_SETTLE_GRACE_MS; elapsed += 50) {
      seen.push(hook.result.current)
      advance(50)
    }
    expect(seen).not.toContain(true)
  })

  it("shows skeletons for a slow fetch and drops them in the render the prepend lands", () => {
    const hook = render({ oldestEventId: "evt_2", isFetchingOlder: true })
    expect(hook.result.current).toBe(false)
    advance(OLDER_SKELETON_APPEAR_DELAY_MS)
    expect(hook.result.current).toBe(true)

    // isFetchingOlder flips before the IDB live query re-emits: still covered.
    hook.rerender({ oldestEventId: "evt_2", isFetchingOlder: false })
    expect(hook.result.current).toBe(true)

    hook.rerender({ oldestEventId: "evt_1", isFetchingOlder: false })
    expect(hook.result.current).toBe(false)
  })

  it("clears skeletons after the settle grace when a slow fetch returns no page", () => {
    const hook = render({ oldestEventId: "evt_1", isFetchingOlder: true })
    advance(OLDER_SKELETON_APPEAR_DELAY_MS)
    hook.rerender({ oldestEventId: "evt_1", isFetchingOlder: false })
    expect(hook.result.current).toBe(true)

    advance(OLDER_SKELETON_SETTLE_GRACE_MS)
    expect(hook.result.current).toBe(false)
  })
})
