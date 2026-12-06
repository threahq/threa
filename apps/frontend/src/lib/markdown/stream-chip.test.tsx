import { describe, expect, it } from "vitest"
import { getEmojiArtUrl } from "@threahq/types"
import { render } from "@/test"
import { EmojiProvider } from "./emoji-context"
import { StreamChip } from "./stream-chip"

describe("StreamChip", () => {
  it("should draw an emoji in the stream's name as its image", () => {
    const { container } = render(
      <EmojiProvider emojis={[]} workspaceId="ws_1">
        <StreamChip id="stream_1" slug="launch🚀" />
      </EmojiProvider>
    )

    const img = container.querySelector("img")
    expect({ src: img?.getAttribute("src"), alt: img?.getAttribute("alt") }).toEqual({
      src: getEmojiArtUrl("ws_1", "🚀"),
      alt: "🚀",
    })
  })
})
