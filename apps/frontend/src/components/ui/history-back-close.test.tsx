import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { useState } from "react"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { createMemoryRouter, Link, RouterProvider } from "react-router-dom"
import * as mobileModule from "@/hooks/use-mobile"
import { __resetOverlayHistoryForTests, afterOverlayHistory, attachOverlayHistoryRouter } from "./history-back-close"
import { Drawer, DrawerContent, DrawerTitle } from "./drawer"
import { Dialog, DialogContent, DialogTitle } from "./dialog"
import { MediaGalleryProvider, useMediaGallery } from "@/contexts/media-gallery-context"
import { CodeViewerProvider, useCodeViewerOptional } from "@/contexts/code-viewer-context"
import * as highlighterModule from "@/lib/markdown/highlighter"

afterEach(() => {
  vi.restoreAllMocks()
  __resetOverlayHistoryForTests()
})

function DrawerHarness() {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <span>{open ? "drawer-open" : "drawer-closed"}</span>
      <button onClick={() => setOpen(true)}>open-drawer</button>
      <button onClick={() => setOpen(false)}>close-drawer</button>
      <Link to="/other" onClick={() => setOpen(false)}>
        navigate-item
      </Link>
      <Link to={`${STREAM_PATH}?settings=profile`} replace onClick={() => setOpen(false)}>
        settings-item
      </Link>
      <Drawer open={open} onOpenChange={setOpen}>
        <DrawerContent>
          <DrawerTitle>Menu</DrawerTitle>
        </DrawerContent>
      </Drawer>
    </div>
  )
}

function StackedHarness() {
  const [aOpen, setAOpen] = useState(false)
  const [bOpen, setBOpen] = useState(false)
  return (
    <div>
      <span>{aOpen ? "a-open" : "a-closed"}</span>
      <span>{bOpen ? "b-open" : "b-closed"}</span>
      <button onClick={() => setAOpen(true)}>open-a</button>
      <button onClick={() => setBOpen(true)}>open-b</button>
      <button
        onClick={() => {
          setAOpen(false)
          setBOpen(true)
        }}
      >
        handoff-a-to-b
      </button>
      <button
        onClick={() => {
          setAOpen(false)
          setBOpen(false)
        }}
      >
        close-both
      </button>
      <Link to={`${STREAM_PATH}?panel=1`} onClick={() => setBOpen(false)}>
        reply-item
      </Link>
      <Link
        to={`${STREAM_PATH}?panel=1`}
        onClick={() => {
          setAOpen(false)
          setBOpen(false)
        }}
      >
        leave-both
      </Link>
      <Drawer open={aOpen} onOpenChange={setAOpen}>
        <DrawerContent>
          <DrawerTitle>A</DrawerTitle>
        </DrawerContent>
      </Drawer>
      <Drawer open={bOpen} onOpenChange={setBOpen}>
        <DrawerContent>
          <DrawerTitle>B</DrawerTitle>
        </DrawerContent>
      </Drawer>
    </div>
  )
}

const STREAM_PATH = "/w/ws1/s/stream1"

function makeRouter(ui: React.ReactElement) {
  const router = createMemoryRouter(
    [
      {
        children: [
          { path: "/other", element: <div>other-page</div> },
          { path: STREAM_PATH, element: ui },
        ],
      },
    ],
    { initialEntries: ["/other", STREAM_PATH], initialIndex: 1 }
  )
  attachOverlayHistoryRouter(router)
  return router
}

function countPushes(router: ReturnType<typeof makeRouter>) {
  const pushes = { count: 0, urls: [] as string[] }
  router.subscribe((state) => {
    if (state.historyAction !== "PUSH") return
    pushes.count += 1
    pushes.urls.push(state.location.pathname + state.location.search)
  })
  return pushes
}

async function openDrawer(router: ReturnType<typeof makeRouter>, name = "open-drawer") {
  const keyBefore = router.state.location.key
  fireEvent.click(screen.getByText(name))
  await waitFor(() => expect(router.state.location.key).not.toBe(keyBefore))
}

describe("HistoryBackClose via Drawer (mobile)", () => {
  beforeEach(() => {
    vi.spyOn(mobileModule, "useIsMobile").mockReturnValue(true)
  })

  it("back gesture closes the drawer and stays on the page", async () => {
    const router = makeRouter(<DrawerHarness />)
    render(<RouterProvider router={router} />)

    await openDrawer(router)
    expect(router.state.location.pathname).toBe(STREAM_PATH)

    await act(async () => {
      await router.navigate(-1)
    })

    await waitFor(() => expect(screen.getByText("drawer-closed")).toBeInTheDocument())
    expect(router.state.location.pathname).toBe(STREAM_PATH)
  })

  it("closing via UI pops the sentinel entry so back leaves the page", async () => {
    const router = makeRouter(<DrawerHarness />)
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    await openDrawer(router)
    fireEvent.click(screen.getByText("close-drawer"))

    await waitFor(() => expect(router.state.location.key).toBe(initialKey))

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })

  it("survives a forward navigation: back returns to the drawer's entry, the next back closes it", async () => {
    const router = makeRouter(<DrawerHarness />)
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    await openDrawer(router)
    const drawerKey = router.state.location.key
    const pushes = countPushes(router)

    await act(async () => {
      await router.navigate(`${STREAM_PATH}?x=1`)
    })
    await act(async () => {})
    expect(screen.getByText("drawer-open")).toBeInTheDocument()
    expect(pushes.count).toBe(1)

    await act(async () => {
      await router.navigate(-1)
    })
    await act(async () => {})
    expect(router.state.location.key).toBe(drawerKey)
    expect(screen.getByText("drawer-open")).toBeInTheDocument()
    expect(pushes.count).toBe(1)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByText("drawer-closed")).toBeInTheDocument())
    expect(router.state.location.key).toBe(initialKey)
    expect(pushes.count).toBe(1)
  })

  it("back closes only the top drawer of a stack", async () => {
    const router = makeRouter(<StackedHarness />)
    render(<RouterProvider router={router} />)

    await openDrawer(router, "open-a")
    fireEvent.click(screen.getByText("open-b"))
    await waitFor(() => expect(screen.getByText("b-open")).toBeInTheDocument())

    await act(async () => {
      await router.navigate(-1)
    })

    await waitFor(() => expect(screen.getByText("b-closed")).toBeInTheDocument())
    expect(screen.getByText("a-open")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe(STREAM_PATH)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByText("a-closed")).toBeInTheDocument())
    expect(router.state.location.pathname).toBe(STREAM_PATH)
  })

  it("an entry left behind by a drawer that closed while pushing is popped on landing, never re-pushed", async () => {
    const router = makeRouter(<StackedHarness />)
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    await openDrawer(router, "open-a")
    const aKey = router.state.location.key
    fireEvent.click(screen.getByText("open-b"))
    await waitFor(() => expect(router.state.location.key).not.toBe(aKey))
    fireEvent.click(screen.getByText("reply-item"))
    await waitFor(() => expect(router.state.location.search).toBe("?panel=1"))
    await act(async () => {})
    expect(screen.getByText("b-closed")).toBeInTheDocument()
    expect(screen.getByText("a-open")).toBeInTheDocument()
    const pushes = countPushes(router)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.key).toBe(aKey))
    expect(screen.getByText("a-open")).toBeInTheDocument()
    expect(router.state.location.search).toBe("")
    expect(pushes.count).toBe(0)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByText("a-closed")).toBeInTheDocument())
    expect(router.state.location.key).toBe(initialKey)
    expect(pushes.count).toBe(0)
  })

  it("a menu item that closes the drawer and pushes a route actually navigates", async () => {
    const router = makeRouter(<DrawerHarness />)
    render(<RouterProvider router={router} />)

    await openDrawer(router)
    fireEvent.click(screen.getByText("navigate-item"))

    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
    await act(async () => {})
    expect(router.state.location.pathname).toBe("/other")
  })

  it("a navigation queued with afterOverlayHistory waits for the sentinel's pop, so back leaves the page", async () => {
    const router = makeRouter(<DrawerHarness />)
    render(<RouterProvider router={router} />)
    const lengthBefore = window.history.length

    await openDrawer(router)
    fireEvent.click(screen.getByText("close-drawer"))
    afterOverlayHistory(() => {
      void router.navigate(`${STREAM_PATH}?panel=b`, { replace: true })
    })

    await waitFor(() => expect(router.state.location.search).toBe("?panel=b"))
    expect(window.history.length).toBe(lengthBefore)
    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })

  it("same-tick handoff (close A, open B) keeps back working for B", async () => {
    const router = makeRouter(<StackedHarness />)
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    await openDrawer(router, "open-a")
    fireEvent.click(screen.getByText("handoff-a-to-b"))
    await waitFor(() => expect(screen.getByText("b-open")).toBeInTheDocument())
    expect(screen.getByText("a-closed")).toBeInTheDocument()

    await act(async () => {})
    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByText("b-closed")).toBeInTheDocument())
    expect(router.state.location.pathname).toBe(STREAM_PATH)

    await waitFor(() => expect(router.state.location.key).toBe(initialKey))
    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })
})

function DialogHarness() {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <span>{open ? "dialog-open" : "dialog-closed"}</span>
      <button onClick={() => setOpen(true)}>open-dialog</button>
      <button onClick={() => setOpen(false)}>close-dialog</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Preview</DialogTitle>
        </DialogContent>
      </Dialog>
    </div>
  )
}

describe("HistoryBackClose via Dialog (desktop)", () => {
  beforeEach(() => {
    vi.spyOn(mobileModule, "useIsMobile").mockReturnValue(false)
  })

  it("takes an entry like on mobile: back closes it and stays, UI close pops it", async () => {
    const router = makeRouter(<DialogHarness />)
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    await openDrawer(router, "open-dialog")
    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByText("dialog-closed")).toBeInTheDocument())
    expect(router.state.location.pathname).toBe(STREAM_PATH)

    await openDrawer(router, "open-dialog")
    fireEvent.click(screen.getByText("close-dialog"))
    await waitFor(() => expect(router.state.location.key).toBe(initialKey))
    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })
})

function GalleryHarness() {
  const { mediaAttachmentId, openMedia, closeMedia } = useMediaGallery()
  const open = mediaAttachmentId !== null
  return (
    <div>
      <span>{open ? "gallery-open" : "gallery-closed"}</span>
      <button onClick={() => openMedia("attach_1")}>open-gallery</button>
      <button onClick={() => openMedia("attach_2")}>next-item</button>
      <button onClick={closeMedia}>close-gallery</button>
      <Dialog open={open} onOpenChange={(next) => !next && closeMedia()} historyEntry={false}>
        <DialogContent>
          <DialogTitle>Media</DialogTitle>
        </DialogContent>
      </Dialog>
    </div>
  )
}

describe.each([
  ["mobile", true],
  ["desktop", false],
])("HistoryBackClose with the URL-driven media gallery (%s)", (_, isMobile) => {
  beforeEach(() => {
    vi.spyOn(mobileModule, "useIsMobile").mockReturnValue(isMobile)
  })

  it("closing via the gallery's own control pops its entry so the next back leaves the page", async () => {
    const router = makeRouter(
      <MediaGalleryProvider>
        <GalleryHarness />
      </MediaGalleryProvider>
    )
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    fireEvent.click(screen.getByText("open-gallery"))
    await waitFor(() => expect(router.state.location.search).toBe("?media=attach_1"))
    await act(async () => {})

    fireEvent.click(screen.getByText("close-gallery"))
    await waitFor(() => expect(screen.getByText("gallery-closed")).toBeInTheDocument())
    await waitFor(() => expect(router.state.location.key).toBe(initialKey))

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })

  it("one back press closes the gallery, clears ?media= and stays on the page", async () => {
    const router = makeRouter(
      <MediaGalleryProvider>
        <GalleryHarness />
      </MediaGalleryProvider>
    )
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    fireEvent.click(screen.getByText("open-gallery"))
    await waitFor(() => expect(screen.getByText("gallery-open")).toBeInTheDocument())
    await waitFor(() => expect(router.state.location.search).toBe("?media=attach_1"))
    await act(async () => {})

    await act(async () => {
      await router.navigate(-1)
    })

    await waitFor(() => expect(screen.getByText("gallery-closed")).toBeInTheDocument())
    await waitFor(() => expect(router.state.location.key).toBe(initialKey))
    expect(router.state.location.pathname).toBe(STREAM_PATH)
    expect(router.state.location.search).toBe("")

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })
})

function GalleryWithCodeViewerHarness() {
  const { mediaAttachmentId, openMedia, closeMedia } = useMediaGallery()
  const codeViewer = useCodeViewerOptional()
  const open = mediaAttachmentId !== null
  return (
    <div>
      <span>{open ? "gallery-open" : "gallery-closed"}</span>
      <button onClick={() => openMedia("attach_1")}>open-gallery</button>
      <Dialog open={open} onOpenChange={(next) => !next && closeMedia()} historyEntry={false}>
        <DialogContent>
          <DialogTitle>Media</DialogTitle>
          <button onClick={() => codeViewer?.open({ code: "const a = 1", languageId: "typescript" })}>
            open-code-viewer
          </button>
        </DialogContent>
      </Dialog>
    </div>
  )
}

describe("HistoryBackClose with the code viewer stacked over the gallery (mobile)", () => {
  beforeEach(() => {
    vi.spyOn(mobileModule, "useIsMobile").mockReturnValue(true)
    vi.spyOn(highlighterModule, "tryHighlightSync").mockReturnValue("<pre><code>const a = 1</code></pre>")
  })

  it("peels one overlay per back press: viewer first, then the gallery", async () => {
    const router = makeRouter(
      <MediaGalleryProvider>
        <CodeViewerProvider>
          <GalleryWithCodeViewerHarness />
        </CodeViewerProvider>
      </MediaGalleryProvider>
    )
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    fireEvent.click(screen.getByText("open-gallery"))
    await waitFor(() => expect(screen.getByText("gallery-open")).toBeInTheDocument())
    await waitFor(() => expect(router.state.location.search).toBe("?media=attach_1"))
    await act(async () => {})

    fireEvent.click(screen.getByText("open-code-viewer"))
    await waitFor(() => expect(screen.getByRole("button", { name: "Wrap lines" })).toBeInTheDocument())
    await act(async () => {})
    const pushes = countPushes(router)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.queryByRole("button", { name: "Wrap lines" })).not.toBeInTheDocument())
    expect(screen.getByText("gallery-open")).toBeInTheDocument()
    expect(router.state.location.search).toBe("?media=attach_1")
    expect(pushes.count).toBe(0)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(screen.getByText("gallery-closed")).toBeInTheDocument())
    await waitFor(() => expect(router.state.location.key).toBe(initialKey))
    expect(router.state.location.search).toBe("")

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })
})

describe("HistoryBackClose via Drawer (desktop)", () => {
  it("opening pushes nothing; back navigates away", async () => {
    vi.spyOn(mobileModule, "useIsMobile").mockReturnValue(false)
    const router = makeRouter(<DrawerHarness />)
    render(<RouterProvider router={router} />)
    const initialKey = router.state.location.key

    fireEvent.click(screen.getByText("open-drawer"))
    expect(await screen.findByText("drawer-open")).toBeInTheDocument()
    await act(async () => {})
    expect(router.state.location.key).toBe(initialKey)

    await act(async () => {
      await router.navigate(-1)
    })
    await waitFor(() => expect(router.state.location.pathname).toBe("/other"))
  })
})
