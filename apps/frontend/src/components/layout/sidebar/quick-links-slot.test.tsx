import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import { spyOnExport } from "@/test/spy"
import * as boardModeBlockModule from "./board-mode-block"
import * as boardLinkRowModule from "./board-link-row"
import { buildQuickLinksSlot, type QuickLinksSlotOptions } from "./quick-links-slot"

const NO_QUICK_LINKS: QuickLinksSlotOptions = {
  isBoardPage: true,
  quickLinks: null,
  workspaceId: "ws_1",
  userId: "usr_1",
  lensTotals: null,
  unreadStreamCount: 0,
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("buildQuickLinksSlot", () => {
  it("should keep the board block on the board and render nothing in chats when the layout has no quick-links section", () => {
    spyOnExport(boardModeBlockModule, "BoardModeBlock").mockReturnValue((() => (
      <nav aria-label="Board block" />
    )) as typeof boardModeBlockModule.BoardModeBlock)
    spyOnExport(boardLinkRowModule, "ChatsLinkRow").mockReturnValue((() => (
      <a href="/w/ws_1">Chats</a>
    )) as typeof boardLinkRowModule.ChatsLinkRow)

    render(<>{buildQuickLinksSlot(NO_QUICK_LINKS)}</>)

    expect({
      boardBlock: screen.queryByRole("navigation", { name: "Board block" }) !== null,
      chatsSlot: buildQuickLinksSlot({ ...NO_QUICK_LINKS, isBoardPage: false }),
    }).toEqual({ boardBlock: true, chatsSlot: undefined })
  })
})
