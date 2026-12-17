import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import * as contextsModule from "@/contexts"
import { PanelProvider } from "@/contexts"
import * as paneShortcutsModule from "@/components/layout/pane-shortcuts"
import * as scopeDraftPreviewModule from "@/hooks/use-scope-draft-preview"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as deviceModule from "@/lib/device"
import { readDraftTarget, readDraftType } from "@/lib/board-target-store"
import { formatPanelLayout, PANEL_PARAM, type PanelLayout } from "@/lib/panel-tabs"
import type { CachedStream } from "@/stores/workspace-store"
import { NewMessageKeyboardHandler } from "./new-message-keyboard-handler"

const WS = "ws_1"
const NEW_MESSAGE_PANE = "page:new"

function stream(id: string, overrides: Partial<CachedStream> = {}): CachedStream {
  return { id, type: "channel", archivedAt: null, e2eEnabled: false, ...overrides } as CachedStream
}

function withPanes(path: string, layout: PanelLayout): string {
  return `${path}?${PANEL_PARAM}=${formatPanelLayout(layout)}`
}

function LocationProbe() {
  const location = useLocation()
  return (
    <span data-testid="location">
      {location.pathname}
      {decodeURIComponent(location.search)}
    </span>
  )
}

interface Setup {
  pane?: string | null
  route?: string
  streams?: CachedStream[]
}

function pressNewMessage({ pane = null, route = `/w/${WS}`, streams = [] }: Setup) {
  const setCurrentPane = vi.fn()
  const landFocus = vi.fn()
  const realUsePanel = contextsModule.usePanel
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({ preferences: {} } as never)
  vi.spyOn(contextsModule, "usePanel").mockImplementation(() => ({ ...realUsePanel(), setCurrentPane }))
  vi.spyOn(contextsModule, "useCurrentPane").mockReturnValue(pane)
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue(streams)
  vi.spyOn(scopeDraftPreviewModule, "useBoardDraftsReady").mockReturnValue(true)
  vi.spyOn(scopeDraftPreviewModule, "useScopeDraftPreview").mockReturnValue(null)
  vi.spyOn(paneShortcutsModule, "landFocus").mockImplementation(landFocus)
  render(
    <MemoryRouter initialEntries={[route]}>
      <PanelProvider>
        <NewMessageKeyboardHandler workspaceId={WS} />
        <LocationProbe />
      </PanelProvider>
    </MemoryRouter>
  )
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "n", code: "KeyN", metaKey: true, ctrlKey: true }))
  })
  return { setCurrentPane, landFocus, location: () => screen.getByTestId("location").textContent }
}

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(deviceModule, "isStandaloneApp").mockReturnValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("NewMessageKeyboardHandler", () => {
  it("opens the New message page as a Message to the focused pane's stream, over the main view's", () => {
    const { location, landFocus } = pressNewMessage({
      pane: "stream_pane",
      route: `/w/${WS}/s/stream_main`,
      streams: [stream("stream_pane"), stream("stream_main")],
    })
    expect({ location: location(), target: readDraftTarget(WS), type: readDraftType(WS) }).toEqual({
      location: `/w/${WS}/new`,
      target: "stream_pane",
      type: "message",
    })
    expect(landFocus).toHaveBeenCalledWith({ current: 0 }, NEW_MESSAGE_PANE)
  })

  it("falls back to the main view stream when the focused pane is a conversation", () => {
    pressNewMessage({ pane: "conv:c_1", route: `/w/${WS}/s/stream_main`, streams: [stream("stream_main")] })
    expect(readDraftTarget(WS)).toBe("stream_main")
  })

  it("leaves the target unpicked when here is not postable", () => {
    const archived = stream("stream_old", { archivedAt: "2026-01-01" })
    const { location } = pressNewMessage({ route: `/w/${WS}/s/stream_old`, streams: [archived] })
    expect({ location: location(), target: readDraftTarget(WS) }).toEqual({ location: `/w/${WS}/new`, target: "" })
  })

  it("opens the page in the main view and keeps the side panes", () => {
    const side = { ids: ["stream_side"], active: "stream_side" }
    const { location } = pressNewMessage({
      route: withPanes(`/w/${WS}/s/stream_main`, {
        columns: [[{ ids: ["stream_main"], active: "stream_main" }], [side]],
      }),
      streams: [stream("stream_main"), stream("stream_side")],
    })
    expect(location()).toBe(`/w/${WS}/new?panel=stream_side`)
  })

  it("focuses the New message page already showing instead of opening another", () => {
    const route = withPanes(`/w/${WS}/s/stream_main`, {
      columns: [
        [{ ids: ["stream_main"], active: "stream_main" }],
        [{ ids: [NEW_MESSAGE_PANE], active: NEW_MESSAGE_PANE }],
      ],
    })
    const { location, setCurrentPane, landFocus } = pressNewMessage({ route, streams: [stream("stream_main")] })
    expect({
      location: location(),
      target: readDraftTarget(WS),
      focused: setCurrentPane.mock.calls,
      landed: landFocus.mock.calls,
    }).toEqual({
      location: route,
      target: "",
      focused: [[NEW_MESSAGE_PANE]],
      landed: [[{ current: 0 }, NEW_MESSAGE_PANE]],
    })
  })

  it("brings the New message tab to the front when it sits behind another tab", () => {
    const main = { ids: ["stream_main"], active: "stream_main" }
    const { location, setCurrentPane } = pressNewMessage({
      route: withPanes(`/w/${WS}/s/stream_main`, {
        columns: [[main], [{ ids: [NEW_MESSAGE_PANE, "stream_side"], active: "stream_side" }]],
      }),
      streams: [stream("stream_main")],
    })
    expect({ location: location(), focused: setCurrentPane.mock.calls }).toEqual({
      location: `/w/${WS}/s/stream_main?panel=${NEW_MESSAGE_PANE}*.stream_side`,
      focused: [[NEW_MESSAGE_PANE]],
    })
  })
})
