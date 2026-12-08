import { Suspense, startTransition, useEffect } from "react"
import { describe, it, expect } from "vitest"
import { act, render } from "@testing-library/react"
import { useStableCallback } from "./use-stable-callback"

const pending = new Promise<never>(() => {})

function Probe({
  callback,
  suspend,
  onCommit,
}: {
  callback: () => string
  suspend: boolean
  onCommit: (stable: () => string) => void
}) {
  const stable = useStableCallback(callback)
  useEffect(() => onCommit(stable))
  if (suspend) throw pending
  return null
}

describe("useStableCallback", () => {
  it("should keep calling the committed callback when a newer render sits uncommitted in a transition", async () => {
    let committed: (() => string) | null = null
    const onCommit = (stable: () => string) => {
      committed = stable
    }
    const { rerender } = render(
      <Suspense fallback={null}>
        <Probe callback={() => "current stream"} suspend={false} onCommit={onCommit} />
      </Suspense>
    )

    await act(async () => {
      startTransition(() => {
        rerender(
          <Suspense fallback={null}>
            <Probe callback={() => "next stream"} suspend onCommit={onCommit} />
          </Suspense>
        )
      })
    })

    expect(committed!()).toBe("current stream")
  })
})
