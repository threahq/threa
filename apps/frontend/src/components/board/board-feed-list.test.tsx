import { createRef, type RefObject } from "react"
import { describe, expect, it } from "vitest"
import { act, render } from "@testing-library/react"
import { Virtualizer } from "virtua"

function list(scrollRef: RefObject<HTMLDivElement | null>, keys: readonly string[], anchorKey?: string) {
  return (
    <div ref={scrollRef}>
      <Virtualizer scrollRef={scrollRef} itemKeys={keys} anchorKey={anchorKey}>
        {keys.map((key) => (
          <div key={key}>{key}</div>
        ))}
      </Virtualizer>
    </div>
  )
}

describe("anchored joins", () => {
  it("should make room for every join when several land before the browser reports a scroll", async () => {
    const scrollRef = createRef<HTMLDivElement>()
    const { rerender } = render(list(scrollRef, ["a", "b"]))
    await act(async () => {})
    rerender(list(scrollRef, ["new-1", "a", "b"], "a"))
    const room = scrollRef.current!.scrollTop
    expect(room).toBeGreaterThan(0)

    rerender(list(scrollRef, ["new-2", "new-1", "a", "b"], "a"))
    expect(scrollRef.current!.scrollTop).toBe(room * 2)

    rerender(list(scrollRef, ["a", "b"], "a"))
    expect(scrollRef.current!.scrollTop).toBe(0)
  })
})
