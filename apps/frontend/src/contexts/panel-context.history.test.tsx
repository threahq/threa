import { afterEach, beforeEach, describe, it, expect, vi } from "vitest"
import { render, screen, act, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, Link, RouterProvider, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import * as mobile from "@/hooks/use-mobile"
import { navigateAfterShareHandoff } from "@/lib/share-navigation"
import { formatPanelLayout, keepPanelParamReadable } from "@/lib/panel-tabs"
import { PanelProvider, PaneScope, useCurrentPane, usePanel } from "./panel-context"

/**
 * On mobile an open panel takes over the whole screen, so the platform back
 * gesture has to close it rather than leave the page. These exercise the real
 * router: `router.navigate(-1)` is the back gesture, and the assertions are on
 * where it lands.
 */

function Probe() {
  const { openPanel, closePanel, getPanelUrl } = usePanel()
  const location = useLocation()
  return (
    <div>
      <span data-testid="loc">{`${location.pathname}${location.search}`}</span>
      <button onClick={() => openPanel("conv:a")}>open a</button>
      <button onClick={() => openPanel("conv:b", { replace: true })}>supersede with b</button>
      {/* How most panels actually open — branch rows, thread anchors (INV-40). */}
      <Link to={getPanelUrl("conv:c")}>link to c</Link>
      <button onClick={closePanel}>close</button>
    </div>
  )
}

function mount(initialEntries: string[], probe = <Probe />) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: <PanelProvider>{probe}</PanelProvider>,
      },
    ],
    { initialEntries, initialIndex: initialEntries.length - 1 }
  )
  keepPanelParamReadable(router)
  render(<RouterProvider router={router} />)
  const back = async () => {
    await act(async () => {
      await router.navigate(-1)
    })
  }
  const forward = async () => {
    await act(async () => {
      await router.navigate(1)
    })
  }
  const replaceWith = async (to: string) => {
    await act(async () => {
      await router.navigate(to, { replace: true })
    })
  }
  return { back, forward, replaceWith, loc: () => screen.getByTestId("loc").textContent }
}

const BOARD = "/board?lens=all"
const STREAM = "/s/stream_1"

describe("panel history", () => {
  it("pushes an entry, so back closes the panel instead of leaving the page", async () => {
    const user = userEvent.setup()
    const { back, loc } = mount([STREAM, BOARD])

    await user.click(screen.getByRole("button", { name: "open a" }))
    expect(loc()).toBe("/board?lens=all&panel=conv:a")

    await back()
    expect(loc()).toBe(BOARD)
  })

  it("pops the entry it pushed when closed in the UI, leaving no duplicate", async () => {
    const user = userEvent.setup()
    const { back, loc } = mount([STREAM, BOARD])

    await user.click(screen.getByRole("button", { name: "open a" }))
    await user.click(screen.getByRole("button", { name: "close" }))
    expect(loc()).toBe(BOARD)

    // The board is reached in ONE back press, not two — closing consumed the
    // entry opening added rather than stacking a second board entry on top.
    await back()
    expect(loc()).toBe(STREAM)
  })

  it("closes a deep-linked panel without popping — that entry isn't ours to consume", async () => {
    const user = userEvent.setup()
    const { back, loc } = mount([STREAM, `${BOARD}&panel=conv:a`])

    await user.click(screen.getByRole("button", { name: "close" }))
    // Popping here would have left the app entirely.
    expect(loc()).toBe(BOARD)

    await back()
    expect(loc()).toBe(STREAM)
  })

  it("a superseding open replaces, so back skips the panel it replaced", async () => {
    const user = userEvent.setup()
    const { back, loc } = mount([STREAM, BOARD])

    await user.click(screen.getByRole("button", { name: "open a" }))
    await user.click(screen.getByRole("button", { name: "supersede with b" }))
    expect(loc()).toBe("/board?lens=all&panel=conv:b")

    // A promoted draft's old id no longer resolves — back must reach the board.
    await back()
    expect(loc()).toBe(BOARD)
  })

  it("pops a panel opened by a <Link>, which never calls openPanel at all", async () => {
    const user = userEvent.setup()
    const { back, loc } = mount([STREAM, BOARD])

    await user.click(screen.getByRole("link", { name: "link to c" }))
    expect(loc()).toBe("/board?lens=all&panel=conv:c")

    await user.click(screen.getByRole("button", { name: "close" }))
    expect(loc()).toBe(BOARD)
    // One press reaches the stream: closing consumed the Link's entry instead of
    // overwriting it and stranding a board entry that reads as a dead back press.
    await back()
    expect(loc()).toBe(STREAM)
  })
})

/** Each open tab as the stream page renders it: scoped, with its own close, an
 *  in-place breadcrumb, and its strip link. */
function TabsProbe() {
  const { layout, getPanelUrl, getTabUrl, setCurrentPane, reopenTab, closeTabs, openPanel } = usePanel()
  const location = useLocation()
  return (
    <div>
      <span data-testid="loc">{`${location.pathname}${location.search}${location.hash}`}</span>
      <span data-testid="key">{location.key}</span>
      <span data-testid="front">{useCurrentPane()}</span>
      <span data-testid="layout">{formatPanelLayout(layout)}</span>
      <button onClick={() => setCurrentPane("stream_main")}>work in stream_main</button>
      <button onClick={() => setCurrentPane("stream_a")}>work in stream_a</button>
      <button onClick={() => setCurrentPane("stream_b")}>work in stream_b</button>
      <button onClick={() => setCurrentPane("conv:c")}>work in conv:c</button>
      <button onClick={() => setCurrentPane("page:board")}>work in page:board</button>
      <button onClick={() => setCurrentPane("page:persona")}>work in page:persona</button>
      <button onClick={() => reopenTab()}>reopen tab</button>
      <button onClick={() => openPanel("conv:c")}>open conv:c</button>
      <button onClick={() => closeTabs(["stream_a", "conv:c"])}>close stream_a and conv:c</button>
      <button onClick={() => closeTabs(["stream_main", "stream_a", "conv:c"])}>close every tab</button>
      <Link to={getPanelUrl("stream_b")}>open b</Link>
      {layout.columns.flat().flatMap((section) =>
        section.ids.map((id) => (
          <PaneScope key={id} panelId={id} section={section} splits={[]}>
            <Link to={getTabUrl(id)} replace>{`tab ${id}`}</Link>
            <ScopedTab />
          </PaneScope>
        ))
      )}
    </div>
  )
}

function ScopedTab() {
  const {
    panelId,
    closePanel,
    getNavigateUrl,
    getPanelUrl,
    getTabUrl,
    openPanel,
    setCurrentPane,
    ownsCover,
    navigateIn,
    pageSearch,
  } = usePanel()
  const [, setSearchParams] = useSearchParams()
  const navigate = useNavigate()
  return (
    <div onPointerDownCapture={() => panelId !== null && setCurrentPane(panelId)}>
      <span data-testid={`query ${panelId}`}>{pageSearch}</span>
      <button onClick={closePanel}>{`close ${panelId}`}</button>
      <button onClick={() => navigateIn({ pathname: "/w/ws/memory", search: "?memo=memo_x" }, false)}>
        {`${panelId} shows memo_x`}
      </button>
      {/* A pane's click capture and its link's click run in one event, before the pressed pane re-renders. */}
      <button
        onClick={() => {
          setCurrentPane(panelId!)
          navigateIn({ pathname: "/w/ws/activity/unread", search: "" }, false)
        }}
      >{`${panelId} filters unread`}</button>
      {/* As a page pane's navigator does: what the pane can't hold goes to the router. */}
      <button
        onClick={() => {
          const to = { pathname: "/w/ws/s/draft_x", search: "" }
          if (!navigateIn(to, false)) navigate(to)
        }}
      >{`${panelId} opens draft_x`}</button>
      <button
        onClick={() => {
          const to = { pathname: "/w/ws/s/stream_x", search: "" }
          if (!navigateIn(to, false)) navigate(to)
        }}
      >{`${panelId} follows a link to stream_x`}</button>
      <button onClick={() => navigateIn({ pathname: `/w/ws/s/${panelId}`, search: "?m=msg_1" }, false)}>
        {`${panelId} links its msg_1`}
      </button>
      <button onClick={() => navigateIn({ pathname: "/w/ws/memory", search: "?memo=memo_x", hash: "#notes" }, false)}>
        {`${panelId} shows memo_x's notes`}
      </button>
      <Link to={getNavigateUrl("stream_x")}>{`${panelId} to x`}</Link>
      <Link to={getPanelUrl("stream_y")}>{`${panelId} opens y`}</Link>
      <Link to={getPanelUrl(`context:${panelId}`)}>{`${panelId} overview`}</Link>
      {/* A section folded on screen lists tabs of other URL sections. */}
      <Link to={getTabUrl("stream_a")} replace>{`${panelId} shows stream_a`}</Link>
      <button onClick={() => openPanel(`${panelId}_real`, { replace: true })}>{`promote ${panelId}`}</button>
      <button onClick={() => openPanel("stream_t", { replace: true })}>{`${panelId} becomes stream_t`}</button>
      <button
        onClick={() =>
          setSearchParams((prev) => {
            const next = new URLSearchParams(prev)
            next.set("m", "msg_9")
            return next
          })
        }
      >{`${panelId} jumps`}</button>
      {ownsCover && <span>{`${panelId} owns the deep link`}</span>}
    </div>
  )
}

function ShareProbe({ targetStreamId }: { targetStreamId: string }) {
  const panel = usePanel()
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <button
      onClick={() => navigateAfterShareHandoff({ workspaceId: "ws", targetStreamId, location, navigate, panel })}
    >{`share to ${targetStreamId}`}</button>
  )
}

const PAGE = "/w/ws/s/stream_main"

describe("panel tabs history", () => {
  const mountTabs = (entries: string[]) => {
    const mounted = mount(entries, <TabsProbe />)
    return { ...mounted, user: userEvent.setup() }
  }

  it("should push a tab and close it on back when a second thread opens", async () => {
    const { user, back, loc } = mountTabs([PAGE, `${PAGE}?panel=stream_a`])

    await user.click(screen.getByRole("link", { name: "open b" }))
    expect(loc()).toBe("/w/ws/s/stream_b?panel=stream_main-stream_a.stream_b")

    await back()
    expect(loc()).toBe(`${PAGE}?panel=stream_a`)
  })

  it("should pop when the closed tab is the one the entry beneath lacks", async () => {
    const { user, back, loc } = mountTabs([PAGE, `${PAGE}?panel=stream_a`])

    await user.click(screen.getByRole("link", { name: "open b" }))
    await user.click(screen.getByRole("button", { name: "close stream_b" }))
    expect(loc()).toBe(`${PAGE}?panel=stream_a`)

    // One press reaches the bare page: the close consumed the tab's entry.
    await back()
    expect(loc()).toBe(PAGE)
  })

  it("should replace in place when the closed tab isn't the newest", async () => {
    const { user, back, loc } = mountTabs([PAGE, `${PAGE}?panel=stream_a`])

    await user.click(screen.getByRole("link", { name: "open b" }))
    await user.click(screen.getByRole("button", { name: "close stream_a" }))
    expect(loc()).toBe("/w/ws/s/stream_b?panel=stream_main-stream_b")

    // Back goes where the user was before b opened, a stays reachable.
    await back()
    expect(loc()).toBe(`${PAGE}?panel=stream_a`)
  })

  it("should reopen the last tab closed beside the page's stream, not over it", async () => {
    const { user, loc } = mountTabs([PAGE, `${PAGE}?panel=stream_a`])

    await user.click(screen.getByRole("button", { name: "close stream_a" }))
    expect(loc()).toBe(PAGE)
    await user.click(screen.getByRole("button", { name: "reopen tab" }))
    expect(loc()).toBe("/w/ws/s/stream_a?panel=stream_main-stream_a")
  })

  it("should close a batch of tabs in one step, so Back lands where it would after closing one", async () => {
    const { user, back, loc } = mountTabs([PAGE, `${PAGE}?panel=stream_a.stream_b.conv:c`])

    await user.click(screen.getByRole("button", { name: "close stream_a and conv:c" }))
    expect(loc()).toBe(`${PAGE}?panel=stream_b`)

    await back()
    expect(loc()).toBe(PAGE)
  })

  it("should drop the deep link when the tab it targeted closes", async () => {
    const { user, loc } = mountTabs([`${PAGE}?panel=stream_a.stream_b&m=msg_1`])

    await user.click(screen.getByRole("button", { name: "close stream_b" }))
    expect(loc()).toBe("/w/ws/s/stream_a?panel=stream_main-stream_a")
  })

  it("should give the deep link to the pane that set it", async () => {
    const { user, loc } = mountTabs([`${PAGE}?panel=stream_a-stream_b&m=msg_1`])

    await user.click(screen.getByRole("button", { name: "stream_a jumps" }))
    expect(loc()).toBe("/w/ws/s/stream_a?panel=stream_main-stream_a-stream_b&m=msg_9")
    expect(screen.queryAllByText(/owns the deep link/).map((owner) => owner.textContent)).toEqual([
      "stream_a owns the deep link",
    ])
  })

  it("should close a stream's overview and draft with its tab", async () => {
    const { user, loc } = mountTabs([`${PAGE}?panel=stream_a.context:stream_a:links-compose:stream_a.stream_b`])

    await user.click(screen.getByRole("button", { name: "close stream_a" }))
    expect(loc()).toBe(`${PAGE}?panel=stream_b`)
  })

  it("should not reopen a second overview of a stream that has one open", async () => {
    const { user, loc } = mountTabs([`${PAGE}?panel=stream_a.context:stream_a:links`])

    await user.click(screen.getByRole("button", { name: "close context:stream_a:links" }))
    await user.click(screen.getByRole("link", { name: "stream_a overview" }))
    expect(loc()).toBe("/w/ws/s/stream_a?panel=stream_main-stream_a-context:stream_a")

    await user.click(screen.getByRole("button", { name: "reopen tab" }))
    expect(loc()).toBe("/w/ws/s/stream_a?panel=stream_main-stream_a-context:stream_a")
  })

  it("should hand the route to the next stream pane when the route's own closes", async () => {
    const { user, loc } = mountTabs([`${PAGE}?panel=stream_a`])

    await user.click(screen.getByRole("button", { name: "close stream_main" }))
    expect(loc()).toBe("/w/ws/s/stream_a")
  })

  it("should land on the pane left, not pop back to the closed stream, when the route's own stream closes", async () => {
    const { user, loc } = mountTabs([PAGE])

    await user.click(screen.getByRole("link", { name: "stream_main overview" }))
    fireEvent.click(screen.getByRole("button", { name: "context:stream_main becomes stream_t" }))
    expect(loc()).toBe("/w/ws/s/stream_t?panel=stream_main-stream_t")
    fireEvent.click(screen.getByRole("button", { name: "close stream_main" }))
    expect(loc()).toBe("/w/ws/s/stream_t")
  })

  it("should keep the last stream pane open", async () => {
    const { user, loc } = mountTabs([`${PAGE}?panel=context:stream_main`])

    await user.click(screen.getByRole("button", { name: "close stream_main" }))
    expect(loc()).toBe(`${PAGE}?panel=context:stream_main`)
  })

  it("should open a second panel as a tab beside the board rather than in place of the first", async () => {
    const { user, loc } = mountTabs(["/w/ws/board?panel=stream_a"])

    await user.click(screen.getByRole("link", { name: "open b" }))
    expect(loc()).toBe("/w/ws/board?panel=stream_a.stream_b")
  })

  it("should jump to a stream's link to its own message in place, keeping the panes, and again once it is there", async () => {
    const { user, back, loc } = mountTabs([PAGE, `${PAGE}?panel=stream_a`])

    await user.click(screen.getByRole("button", { name: "stream_a links its msg_1" }))
    const jumped = { loc: loc(), key: screen.getByTestId("key").textContent }
    expect(jumped.loc).toBe("/w/ws/s/stream_a?m=msg_1&panel=stream_main-stream_a")

    await user.click(screen.getByRole("button", { name: "stream_a links its msg_1" }))
    expect(loc()).toBe(jumped.loc)
    expect(screen.getByTestId("key").textContent).not.toBe(jumped.key)

    // Pressing the pane moved the route to it first.
    await back()
    expect(loc()).toBe("/w/ws/s/stream_a?panel=stream_main-stream_a")
  })

  it("should land on the bare board when its last pane closes, and never close the board", async () => {
    const { user, back, loc } = mountTabs(["/w/ws/board", "/w/ws/board?panel=conv:c"])

    await user.click(screen.getByRole("button", { name: "close page:board" }))
    expect(loc()).toBe("/w/ws/board?panel=conv:c")
    await user.click(screen.getByRole("button", { name: "close conv:c" }))
    expect(loc()).toBe("/w/ws/board")

    // The close popped the pane's entry rather than stacking another board.
    await back()
    expect(loc()).toBe("/w/ws/board")
  })
})

describe("panes on a phone", () => {
  beforeEach(() => {
    vi.spyOn(mobile, "useIsMobile").mockReturnValue(true)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const mountPhone = (entries: string[], probe = <TabsProbe />) => {
    const mounted = mount(entries, probe)
    return { ...mounted, user: userEvent.setup() }
  }
  const front = () => screen.getByTestId("front").textContent
  const layout = () => screen.getByTestId("layout").textContent
  const OVER = `${PAGE}?panel=stream_t`

  it("should open a pane over the route's stream, and close it on Back", async () => {
    const { user, back, loc } = mountPhone([PAGE])

    await user.click(screen.getByRole("link", { name: "stream_main opens y" }))
    expect({ loc: loc(), front: front() }).toEqual({ loc: `${PAGE}?panel=stream_y`, front: "stream_y" })

    await back()
    expect({ loc: loc(), front: front() }).toEqual({ loc: PAGE, front: "stream_main" })
  })

  it("should pop the entry its open pushed when the pane closes", async () => {
    const { user, back, loc } = mountPhone(["/w/ws/activity", PAGE])

    await user.click(screen.getByRole("link", { name: "stream_main opens y" }))
    await user.click(screen.getByRole("button", { name: "close stream_y" }))
    expect({ loc: loc(), front: front() }).toEqual({ loc: PAGE, front: "stream_main" })

    await back()
    expect(loc()).toBe("/w/ws/activity")
  })

  it("should show a pane opened from the one over the route's stream in its place, and close to the stream", async () => {
    const { user, loc } = mountPhone([PAGE, OVER])

    await user.click(screen.getByRole("link", { name: "stream_t opens y" }))
    expect({ loc: loc(), front: front(), layout: layout() }).toEqual({
      loc: `${PAGE}?panel=stream_y`,
      front: "stream_y",
      layout: "stream_main-stream_y",
    })

    await user.click(screen.getByRole("button", { name: "close stream_y" }))
    expect({ loc: loc(), front: front() }).toEqual({ loc: PAGE, front: "stream_main" })
  })

  it("should take the route to a stream a link in the pane names, dropping the pane, with Back to it", async () => {
    const { user, back, loc } = mountPhone([PAGE, OVER])

    await user.click(screen.getByRole("button", { name: "stream_t follows a link to stream_x" }))
    expect({ loc: loc(), front: front() }).toEqual({ loc: "/w/ws/s/stream_x", front: "stream_x" })

    await back()
    expect({ loc: loc(), front: front() }).toEqual({ loc: OVER, front: "stream_t" })
  })

  it("should jump to the pane's link to its own message in place", async () => {
    const { user, loc } = mountPhone([PAGE, OVER])

    await user.click(screen.getByRole("button", { name: "stream_t links its msg_1" }))
    expect({
      loc: loc(),
      front: front(),
      owner: screen.queryByText("stream_t owns the deep link") !== null,
    }).toEqual({ loc: `${OVER}&m=msg_1`, front: "stream_t", owner: true })
  })

  it("should close the pane when a share goes to the route's stream", async () => {
    const { user, loc } = mountPhone(
      [PAGE, OVER],
      <>
        <TabsProbe />
        <ShareProbe targetStreamId="stream_main" />
      </>
    )

    await user.click(screen.getByRole("button", { name: "share to stream_main" }))
    expect({ loc: loc(), front: front() }).toEqual({ loc: PAGE, front: "stream_main" })
  })
})
