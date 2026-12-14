import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { spyOnExport } from "@/test/spy"
import * as contextsModule from "@/contexts"
import * as composePaneModule from "@/components/composer/compose-pane"
import * as newMessageModule from "@/components/composer/new-message-composer"
import * as paneShortcutsModule from "@/components/layout/pane-shortcuts"
import * as overlayStoreModule from "@/stores/compose-overlay-store"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as deviceModule from "@/lib/device"
import { NEW_MESSAGE_DRAFT_KEY } from "@/lib/board/draft-keys"
import type { CachedStream } from "@/stores/workspace-store"
import { NewMessageKeyboardHandler } from "./new-message-keyboard-handler"

const NEW_MESSAGE_PANE = contextsModule.createComposePanelId(NEW_MESSAGE_DRAFT_KEY)

function stream(id: string, overrides: Partial<CachedStream> = {}): CachedStream {
  return { id, type: "channel", archivedAt: null, e2eEnabled: false, ...overrides } as CachedStream
}

interface Setup {
  pane?: string | null
  mainStreamId?: string
  streams?: CachedStream[]
  paneOpen?: boolean
  sheetOpen?: boolean
  href?: string
}

function setup({ pane = null, mainStreamId, streams = [], paneOpen = false, sheetOpen = false, href }: Setup) {
  const open = vi.fn()
  const setCurrentPane = vi.fn()
  const landFocus = vi.fn()
  spyOnExport(contextsModule, "usePreferences").mockReturnValue((() => ({ preferences: {} })) as never)
  spyOnExport(contextsModule, "useCurrentPane").mockReturnValue((() => pane) as never)
  spyOnExport(contextsModule, "usePanel").mockReturnValue((() => ({ setCurrentPane })) as never)
  spyOnExport(contextsModule, "usePaneFocusLanding").mockReturnValue((() => ({ current: 0 })) as never)
  spyOnExport(composePaneModule, "useComposePaneOpen").mockReturnValue((() => paneOpen) as never)
  spyOnExport(overlayStoreModule, "useComposeOverlay").mockReturnValue((() => ({ open: sheetOpen })) as never)
  spyOnExport(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue((() => streams) as never)
  spyOnExport(newMessageModule, "useNewMessage").mockReturnValue((() => ({ href, prefill: vi.fn(), open })) as never)
  spyOnExport(paneShortcutsModule, "landFocus").mockReturnValue(landFocus as never)
  render(<NewMessageKeyboardHandler workspaceId="ws_1" mainStreamId={mainStreamId} />)
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "n", code: "KeyN", metaKey: true, ctrlKey: true }))
  })
  return { open, setCurrentPane, landFocus }
}

beforeEach(() => {
  vi.spyOn(deviceModule, "isStandaloneApp").mockReturnValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("NewMessageKeyboardHandler", () => {
  it("should target the focused pane's stream over the main view", () => {
    const { open } = setup({
      pane: "stream_pane",
      mainStreamId: "stream_main",
      streams: [stream("stream_pane"), stream("stream_main")],
    })
    expect(open).toHaveBeenCalledWith({ target: "stream_pane", type: "message", focus: true })
  })

  it("should fall back to the main view stream when the focused pane is a conversation", () => {
    const { open } = setup({ pane: "conv:c_1", mainStreamId: "stream_main", streams: [stream("stream_main")] })
    expect(open).toHaveBeenCalledWith({ target: "stream_main", type: "message", focus: true })
  })

  it("should open without a target when nothing is here", () => {
    expect(setup({ streams: [] }).open).toHaveBeenCalledWith({ target: undefined, type: "message", focus: true })
  })

  it("should open without a target when here is not postable", () => {
    const archived = stream("stream_old", { archivedAt: "2026-01-01" })
    expect(setup({ mainStreamId: "stream_old", streams: [archived] }).open).toHaveBeenCalledWith({
      target: undefined,
      type: "message",
      focus: true,
    })
  })

  it("should land focus in the new pane when it opens as a pane", () => {
    const { landFocus } = setup({ href: "/w/ws_1?panel=x" })
    expect(landFocus).toHaveBeenCalledWith({ current: 0 }, NEW_MESSAGE_PANE)
  })

  it("should focus the open New message pane instead of reopening it", () => {
    const { open, setCurrentPane, landFocus } = setup({
      paneOpen: true,
      mainStreamId: "stream_main",
      streams: [stream("stream_main")],
    })
    expect({
      opened: open.mock.calls.length,
      focused: setCurrentPane.mock.calls,
      landed: landFocus.mock.calls,
    }).toEqual({
      opened: 0,
      focused: [[NEW_MESSAGE_PANE]],
      landed: [[{ current: 0 }, NEW_MESSAGE_PANE]],
    })
  })

  it("should refocus the open sheet's editor without re-prefilling it", () => {
    const { open } = setup({ sheetOpen: true, mainStreamId: "stream_main", streams: [stream("stream_main")] })
    expect(open.mock.calls).toEqual([[{ focus: true }]])
  })
})
