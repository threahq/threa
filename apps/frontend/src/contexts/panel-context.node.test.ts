import { describe, it, expect } from "vitest"
import { formatPanelLayout, parsePanelLayout, panelIdsOf, readablePanelParam } from "@/lib/panel-tabs"
import { boardBranchReplyDraftKey, boardReplyDraftKey, boardSubtopicDraftKey } from "@/lib/board/draft-keys"
import {
  createDraftPanelId,
  parseDraftPanel,
  isDraftPanel,
  createComposePanelId,
  parseComposeDraft,
} from "./panel-context"

describe("draft panel id round-trip", () => {
  it("round-trips a message anchor, byte-identical to the pre-anchor format", () => {
    const id = createDraftPanelId("stream_1", "msg_anchor")
    expect(id).toBe("draft:stream_1:msg_anchor")
    expect(isDraftPanel(id)).toBe(true)
    expect(parseDraftPanel(id)).toEqual({ parentStreamId: "stream_1", anchorId: "msg_anchor" })
  })
})

describe("conversations list panel id", () => {
  it("round-trips through ?panel= beside its stream", () => {
    const layout = parsePanelLayout("stream_1*.convs:stream_1.conv:conv_1")
    expect(formatPanelLayout(layout)).toBe("stream_1*.convs:stream_1.conv:conv_1")
  })
})

describe("compose panel id", () => {
  it("should round-trip every draft key through ?panel= when the key holds the layout's separators", () => {
    const draftKeys = [
      "stream_1",
      boardReplyDraftKey("conv_1"),
      boardBranchReplyDraftKey("conv_1"),
      boardSubtopicDraftKey("stream_1", "msg_1"),
      "board:new-post",
      "odd-key.with*marks%and**more",
    ]
    const ids = draftKeys.map(createComposePanelId)
    const param = formatPanelLayout({
      columns: [[{ ids: ["page:board"], active: "page:board" }], ...ids.map((id) => [{ ids: [id], active: id }])],
    })
    const search = readablePanelParam(`?${new URLSearchParams({ panel: param! })}`)
    const parsed = parsePanelLayout(new URLSearchParams(search).get("panel"))
    expect(panelIdsOf(parsed).map(parseComposeDraft)).toEqual([null, ...draftKeys])
  })
})
