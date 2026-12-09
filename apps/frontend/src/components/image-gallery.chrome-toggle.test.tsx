import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor, within, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { MediaGalleryProvider } from "@/contexts"
import { attachmentsApi } from "@/api"
import { AttachmentList } from "@/components/timeline/attachment-list"
import * as useMobileModule from "@/hooks/use-mobile"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as touchCapableModule from "@/hooks/use-touch-capable"
import { DOUBLE_TAP_MS } from "@/hooks/use-zoom-pan"
import type { AttachmentSummary } from "@threahq/types"

const WIDTH = 400

const AFTER_WINDOW = DOUBLE_TAP_MS + 150
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let offsetWidthSpy: PropertyDescriptor | undefined

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(attachmentsApi, "getDownloadUrl").mockResolvedValue("https://example.com/img")
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("touch")
  vi.spyOn(touchCapableModule, "useTouchCapable").mockReturnValue(true)
  vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(true)
  offsetWidthSpy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => WIDTH })
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (offsetWidthSpy) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidthSpy)
})

const img = (id: string, filename: string): AttachmentSummary => ({
  id,
  filename,
  mimeType: "image/png",
  sizeBytes: 1024,
})

function renderGallery() {
  const attachments = [img("img_1", "photo1.png"), img("img_2", "photo2.png"), img("img_3", "photo3.png")]
  const router = createMemoryRouter(
    [
      {
        path: "/s",
        element: (
          <MediaGalleryProvider>
            <AttachmentList attachments={attachments} workspaceId="ws_1" />
          </MediaGalleryProvider>
        ),
      },
    ],
    { initialEntries: ["/s"] }
  )
  render(<RouterProvider router={router} />)
}

function tapContainer(): HTMLElement {
  const dialog = screen.getByRole("dialog")
  const strip = dialog.querySelector<HTMLElement>('div[style*="will-change"]')
  const container = strip?.parentElement
  if (!container) throw new Error("tap container not found")
  container.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: WIDTH,
      bottom: 800,
      width: WIDTH,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect
  return container
}

function zoomContainer(): HTMLElement {
  const img = within(screen.getByRole("dialog")).getByAltText("photo2.png")
  const container = img.parentElement
  if (!container) throw new Error("zoom container not found")
  return container
}

function closeButton(): HTMLElement {
  return within(screen.getByRole("dialog")).getByRole("button", { name: /close/i, hidden: true })
}

const chromeHidden = () => closeButton().closest("[inert]") !== null

describe("MediaGallery touch chrome toggle", () => {
  it("hides and re-shows the chrome on a single middle tap, and resets to visible on reopen", async () => {
    const user = userEvent.setup()
    renderGallery()

    await user.click(await screen.findByRole("button", { name: /photo2\.png/i }))
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument())
    expect(chromeHidden()).toBe(false)

    fireEvent.click(tapContainer(), { clientX: WIDTH / 2 })
    expect(chromeHidden()).toBe(false)
    await waitFor(() => expect(chromeHidden()).toBe(true))

    fireEvent.click(tapContainer(), { clientX: WIDTH / 2 })
    await waitFor(() => expect(chromeHidden()).toBe(false))

    fireEvent.click(tapContainer(), { clientX: WIDTH / 2 })
    await waitFor(() => expect(chromeHidden()).toBe(true))
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    await user.click(await screen.findByRole("button", { name: /photo2\.png/i }))
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument())
    expect(chromeHidden()).toBe(false)
  })

  it("should move focus off the action bar when a tap hides the chrome while focus is on it", async () => {
    const user = userEvent.setup()
    renderGallery()
    await user.click(await screen.findByRole("button", { name: /photo2\.png/i }))
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument())
    closeButton().focus()

    fireEvent.click(tapContainer(), { clientX: WIDTH / 2 })
    await waitFor(() => expect(chromeHidden()).toBe(true))

    expect({
      dialogOpen: screen.queryByRole("dialog") !== null,
      focusOnChrome: document.activeElement?.closest("[data-gallery-chrome]") !== null,
      focusInDialog: screen.getByRole("dialog").contains(document.activeElement),
    }).toEqual({ dialogOpen: true, focusOnChrome: false, focusInDialog: true })
  })

  it("keeps edge taps as navigation, not chrome toggles", async () => {
    const user = userEvent.setup()
    renderGallery()

    await user.click(await screen.findByRole("button", { name: /photo2\.png/i }))
    await waitFor(() => expect(screen.getByText("2 / 3")).toBeInTheDocument())

    fireEvent.click(tapContainer(), { clientX: WIDTH * 0.1 })
    await waitFor(() => expect(screen.getByText("1 / 3")).toBeInTheDocument())
    await sleep(AFTER_WINDOW)
    expect(chromeHidden()).toBe(false)

    fireEvent.click(tapContainer(), { clientX: WIDTH * 0.1 })
    await waitFor(() => expect(chromeHidden()).toBe(true))
  })

  it("zoom never hides the chrome, taps toggle while zoomed, and zooming out re-shows it", async () => {
    const user = userEvent.setup()
    renderGallery()

    await user.click(await screen.findByRole("button", { name: /photo2\.png/i }))
    await waitFor(() => expect(screen.getByText("2 / 3")).toBeInTheDocument())
    await waitFor(() => zoomContainer())

    fireEvent.dblClick(zoomContainer(), { clientX: 100, clientY: 100 })
    await sleep(AFTER_WINDOW)
    expect(chromeHidden()).toBe(false)

    fireEvent.click(tapContainer(), { clientX: WIDTH * 0.1 })
    await waitFor(() => expect(chromeHidden()).toBe(true))
    expect(screen.getByText("2 / 3")).toBeInTheDocument()

    fireEvent.dblClick(zoomContainer(), { clientX: 100, clientY: 100 })
    await waitFor(() => expect(chromeHidden()).toBe(false))
  })
})
