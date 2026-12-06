import { describe, expect, it } from "vitest"
import { render, screen } from "@/test"
import { StreamChip } from "./stream-chip"

describe("StreamChip", () => {
  it("should draw an emoji in the stream's name as its art", () => {
    render(<StreamChip id="stream_1" slug="launch🚀" />)

    expect(screen.getByRole("img", { name: "🚀" })).toBeInTheDocument()
  })
})
