import { describe, it, expect } from "vitest"
import { filterChannels, parseChannelQuery } from "./use-channel-suggestion"
import type { ChannelItem } from "./types"

const ITEMS: ChannelItem[] = [
  { id: "stream_pizza", slug: "pizza", name: "#pizza", type: "channel" },
  { id: "stream_general", slug: "general", name: "#general", type: "channel" },
  { id: "stream_pi", slug: "pi-remote-control", name: "Pi remote control", type: "scratchpad" },
  { id: "stream_plan", slug: "pipeline-notes", name: "Pipeline notes", type: "scratchpad" },
]

describe("parseChannelQuery", () => {
  it("reads a leading second sigil as the channels-only scope", () => {
    expect(parseChannelQuery("#pi")).toEqual({ channelsOnly: true, term: "pi" })
  })
})

describe("filterChannels", () => {
  it("ranks channels and scratchpads together on one ladder for a bare query", () => {
    expect(filterChannels(ITEMS, "pi").map((item) => item.id)).toEqual(["stream_pi", "stream_pizza", "stream_plan"])
  })

  it("drops scratchpads once the second sigil narrows the scope", () => {
    expect(filterChannels(ITEMS, "#pi").map((item) => item.id)).toEqual(["stream_pizza"])
  })

  it("matches a scratchpad on its display name, not just the folded slug", () => {
    expect(filterChannels(ITEMS, "remote").map((item) => item.id)).toEqual(["stream_pi"])
  })
})
