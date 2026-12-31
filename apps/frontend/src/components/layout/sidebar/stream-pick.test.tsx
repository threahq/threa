import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { StreamTypes } from "@threahq/types"
import { PanelProvider } from "@/contexts/panel-context"
import { getAsideState, resetAsideStoreCache } from "@/stores/aside-store"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { createMockStream } from "@/test/fixtures"
import { StreamPickProvider, useStreamPick } from "./stream-pick"

function Probe() {
  const pick = useStreamPick()
  const { pathname, search } = useLocation()
  return (
    <button data-testid="pick" data-url={`${pathname}${search}`} onClick={() => pick("stream_aside")}>
      pick
    </button>
  )
}

function pickAsideAt(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <PanelProvider>
        <StreamPickProvider workspaceId="ws_1">
          <Probe />
        </StreamPickProvider>
      </PanelProvider>
    </MemoryRouter>
  )
  const probe = screen.getByTestId("pick")
  fireEvent.click(probe)
  return { url: probe.dataset.url, asideId: getAsideState()?.asideId }
}

describe("picking an aside", () => {
  beforeEach(() => {
    resetAsideStoreCache()
    vi.spyOn(workspaceStoreModule, "getCachedWorkspaceTables").mockReturnValue({
      streams: [
        createMockStream({ id: "stream_host", type: StreamTypes.CHANNEL }),
        createMockStream({ id: "stream_other", type: StreamTypes.CHANNEL }),
        createMockStream({ id: "stream_aside", type: StreamTypes.ASIDE, parentStreamId: "stream_host" }),
      ],
    } as unknown as ReturnType<typeof workspaceStoreModule.getCachedWorkspaceTables>)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetAsideStoreCache()
  })

  it("should go to the host and open the aside there when the host is not on the page", () => {
    expect(pickAsideAt("/w/ws_1/s/stream_other")).toEqual({
      url: "/w/ws_1/s/stream_host",
      asideId: "stream_aside",
    })
  })

  it("should open the aside at once when its host is the focused pane", () => {
    expect(pickAsideAt("/w/ws_1/s/stream_host?panel=stream_host**.stream_other")).toEqual({
      url: "/w/ws_1/s/stream_host?panel=stream_host**.stream_other",
      asideId: "stream_aside",
    })
  })

  it("should keep the aside in front when it is tabbed over its host", () => {
    expect(pickAsideAt("/w/ws_1/s/stream_host?panel=stream_host.aside:stream_host")).toEqual({
      url: "/w/ws_1/s/stream_host?panel=stream_host.aside:stream_host",
      asideId: "stream_aside",
    })
  })
})
