import { describe, expect, it } from "vitest"
import { keepStreamViewsOf, streamViewOf, withStreamView } from "./stream-view"

describe("stream view param", () => {
  it("should keep each pane's view when one pane switches", () => {
    const params = new URLSearchParams("panel=stream_b&board=stream_b")

    const next = withStreamView(params, "stream_a", "board")

    expect({
      a: streamViewOf(next, "stream_a"),
      b: streamViewOf(next, "stream_b"),
      back: withStreamView(next, "stream_a", "timeline").get("board"),
    }).toEqual({ a: "board", b: "board", back: "stream_b" })
  })

  it("should read a repeated id once and drop the param when the last Board view switches back", () => {
    const params = new URLSearchParams("board=stream_a,stream_a")

    expect(withStreamView(params, "stream_a", "timeline").has("board")).toBe(false)
  })

  it("should forget the view of a stream whose pane is no longer shown", () => {
    const params = new URLSearchParams("board=stream_a,stream_b")

    keepStreamViewsOf(params, ["stream_b", "context:stream_a"])

    expect(params.get("board")).toBe("stream_b")
  })
})
