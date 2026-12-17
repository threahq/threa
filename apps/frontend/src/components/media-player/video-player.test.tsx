import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { act, render, screen, waitFor, within, fireEvent } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MediaGalleryProvider } from "@/contexts"
import { attachmentsApi } from "@/api"
import { AttachmentList } from "@/components/timeline/attachment-list"
import * as useMobileModule from "@/hooks/use-mobile"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as touchCapableModule from "@/hooks/use-touch-capable"
import { DOUBLE_TAP_MS } from "@/hooks/use-zoom-pan"
import type { AttachmentSummary } from "@threahq/types"

const WIDTH = 300
const AFTER_WINDOW = DOUBLE_TAP_MS + 150
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let offsetWidthDescriptor: PropertyDescriptor | undefined

function useInput(mode: "mouse" | "touch") {
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue(mode)
  vi.spyOn(touchCapableModule, "useTouchCapable").mockReturnValue(mode === "touch")
  vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(mode === "touch")
}

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem("threa:media-player:preferences")
  vi.spyOn(attachmentsApi, "getDownloadUrl").mockResolvedValue("https://example.com/media")
  vi.spyOn(attachmentsApi, "ensureStoryboard").mockResolvedValue({ status: "unavailable" })
  offsetWidthDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => WIDTH })
})

afterEach(() => {
  if (offsetWidthDescriptor) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidthDescriptor)
})

const attachments: AttachmentSummary[] = [
  { id: "vid_1", filename: "clip.mp4", mimeType: "video/mp4", sizeBytes: 4096, processingStatus: "completed" },
  { id: "img_1", filename: "photo.png", mimeType: "image/png", sizeBytes: 1024 },
]

const dialog = () => screen.getByRole("dialog")
const position = () => within(dialog()).getByText(/^\d+ \/ \d+$/).textContent
const closeButton = () => within(dialog()).getByRole("button", { name: /close/i, hidden: true })
const chromeHidden = () => closeButton().closest("[inert]") !== null

function stubMedia(video: HTMLVideoElement) {
  let time = 0
  Object.defineProperty(video, "currentTime", {
    configurable: true,
    get: () => time,
    set: (t: number) => {
      time = t
    },
  })
  Object.defineProperty(video, "duration", { configurable: true, get: () => 120 })
  Object.defineProperty(video, "buffered", {
    configurable: true,
    get: () => ({ length: 1, start: () => 0, end: () => 30 }),
  })
  video.play = vi.fn(() => Promise.resolve())
  video.pause = vi.fn()
  video.load = vi.fn()
  fireEvent(video, new Event("durationchange"))
}

function surface(): HTMLElement {
  const root = dialog().querySelector<HTMLElement>("[data-media-player]")
  if (!root) throw new Error("player not mounted")
  root.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: WIDTH,
      bottom: 600,
      width: WIDTH,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect
  return root
}

async function openVideo() {
  const user = userEvent.setup()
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
  await user.click(await screen.findByRole("button", { name: /clip\.mp4/i }))
  const video = await waitFor(() => {
    const el = dialog().querySelector("video")
    if (!el) throw new Error("video not mounted")
    return el
  })
  stubMedia(video)
  return { user, video }
}

describe("VideoPlayer in the gallery (mouse)", () => {
  beforeEach(() => useInput("mouse"))

  it("seeks on ←/→ instead of changing item, while ↑/↓ still navigate", async () => {
    const { video } = await openVideo()
    expect(position()).toBe("2 / 2")

    fireEvent.keyDown(dialog(), { key: "ArrowRight" })
    fireEvent.keyDown(dialog(), { key: "ArrowRight" })
    expect({ position: position(), time: video.currentTime }).toEqual({ position: "2 / 2", time: 10 })
    fireEvent.keyDown(dialog(), { key: "ArrowLeft" })
    expect({ position: position(), time: video.currentTime }).toEqual({ position: "2 / 2", time: 5 })

    fireEvent.keyDown(dialog(), { key: "ArrowUp" })
    await waitFor(() => expect(position()).toBe("1 / 2"))
    fireEvent.keyDown(dialog(), { key: "ArrowDown" })
    await waitFor(() => expect(position()).toBe("2 / 2"))
  })

  it("unloads the video when the gallery closes, handing the system media controls back", async () => {
    const { user, video } = await openVideo()
    const open = video.hasAttribute("src")

    await user.click(closeButton())
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())

    expect({ open, closed: video.hasAttribute("src"), unloaded: vi.mocked(video.load).mock.calls.length }).toEqual({
      open: true,
      closed: false,
      unloaded: 1,
    })
  })

  it("toggles playback with Space when the player has focus", async () => {
    const { video } = await openVideo()
    expect(document.activeElement).toBe(surface())
    fireEvent.keyDown(document.activeElement!, { key: " " })
    expect(video.play).toHaveBeenCalledTimes(1)
  })

  async function expireMidPlayback() {
    const getDownloadUrl = vi
      .spyOn(attachmentsApi, "getDownloadUrl")
      .mockImplementation(async (_ws, _id, opts) =>
        opts?.fresh ? "https://example.com/fresh" : "https://example.com/media"
      )
    const { video } = await openVideo()
    fireEvent(video, new Event("loadedmetadata"))
    video.currentTime = 42
    Object.defineProperty(video, "paused", { configurable: true, get: () => false })
    fireEvent(video, new Event("error"))
    await waitFor(() => expect(video.getAttribute("src")).toBe("https://example.com/fresh"))
    fireEvent(video, new Event("emptied"))
    video.currentTime = 0
    return { video, getDownloadUrl }
  }

  it("should resume from the same position on a fresh URL when the signed URL expires mid-playback", async () => {
    const { video, getDownloadUrl } = await expireMidPlayback()
    fireEvent(video, new Event("loadedmetadata"))

    expect({
      freshRequests: getDownloadUrl.mock.calls.filter(([, , opts]) => opts?.fresh).map(([, id, opts]) => [id, opts]),
      time: video.currentTime,
      resumed: vi.mocked(video.play).mock.calls.length,
      alert: !!within(dialog()).queryByRole("alert"),
    }).toEqual({
      freshRequests: [["vid_1", { variant: "processed", fresh: true }]],
      time: 42,
      resumed: 1,
      alert: false,
    })
  })

  it("should say the video can't be played when the fresh URL fails too", async () => {
    const { video, getDownloadUrl } = await expireMidPlayback()
    fireEvent(video, new Event("error"))

    expect(within(dialog()).getByRole("alert")).toHaveTextContent("Can't play this video")
    expect(getDownloadUrl.mock.calls.filter(([, , opts]) => opts?.fresh)).toHaveLength(1)
  })

  it("double-click on the right third seeks +10s, and a chained click adds 10s more", async () => {
    const { video } = await openVideo()
    const root = surface()

    fireEvent.click(root, { clientX: WIDTH - 20 })
    expect(video.play).toHaveBeenCalledTimes(1)
    fireEvent.click(root, { clientX: WIDTH - 20 })
    expect(video.currentTime).toBe(10)
    fireEvent.click(root, { clientX: WIDTH - 20 })
    expect(video.currentTime).toBe(20)
    expect(within(root).getByText("20s")).toBeInTheDocument()
  })
})

describe("VideoPlayer in the gallery (touch)", () => {
  beforeEach(() => useInput("touch"))

  it("a double tap on a side seeks and never toggles the chrome, and edge taps don't navigate", async () => {
    const { video } = await openVideo()
    const root = surface()
    video.currentTime = 60

    fireEvent.click(root, { clientX: 20 })
    fireEvent.click(root, { clientX: 20 })
    expect(video.currentTime).toBe(50)
    fireEvent.click(root, { clientX: 20 })
    expect(video.currentTime).toBe(40)
    expect(within(root).getByText("20s")).toBeInTheDocument()

    await act(() => sleep(AFTER_WINDOW))
    expect({ hidden: chromeHidden(), position: position() }).toEqual({ hidden: false, position: "2 / 2" })
  })
})

const storyboard = {
  status: "ready",
  columns: 10,
  rows: 3,
  tileCount: 24,
  intervalMs: 5000,
  tileWidth: 240,
  tileHeight: 180,
} as const

function serveStoryboard() {
  vi.spyOn(attachmentsApi, "ensureStoryboard").mockResolvedValue(storyboard)
  vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(function (this: HTMLImageElement) {
    queueMicrotask(() => this.dispatchEvent(new Event("load")))
  })
}

function scrubWrap(): HTMLElement {
  const wrap = within(dialog()).getByRole("slider", { name: "Seek" }).closest("[data-media-scrub]")?.parentElement
  if (!wrap) throw new Error("scrub bar not mounted")
  wrap.getBoundingClientRect = () => ({ left: 0, top: 0, width: WIDTH, height: 24 }) as DOMRect
  return wrap
}

const spriteFrame = () => dialog().querySelector<HTMLElement>("[data-storyboard-frame]")
const frameStyle = () => {
  const frame = spriteFrame()
  return frame && !frame.classList.contains("hidden")
    ? { position: frame.style.backgroundPosition, size: frame.style.backgroundSize, width: frame.style.width }
    : null
}

describe("VideoPlayer scrub preview with a storyboard", () => {
  it("hovering shows the sprite tile for that time and never creates a decoder video", async () => {
    useInput("mouse")
    serveStoryboard()
    await openVideo()
    await waitFor(() => expect(spriteFrame()).not.toBeNull())
    const createElement = vi.spyOn(document, "createElement")
    const wrap = scrubWrap()

    fireEvent.pointerMove(wrap, { pointerType: "mouse", clientX: WIDTH / 2 })
    const mid = frameStyle()
    fireEvent.pointerMove(wrap, { pointerType: "mouse", clientX: WIDTH })
    const last = frameStyle()

    expect({
      mid,
      last,
      decoders: createElement.mock.calls.filter(([tag]) => tag === "video").length,
    }).toEqual({
      mid: { position: "-320px -120px", size: "1600px 360px", width: "160px" },
      last: { position: "-480px -240px", size: "1600px 360px", width: "160px" },
      decoders: 0,
    })
  })
})

describe("VideoPlayer scrub preview without a storyboard", () => {
  it("decodes preview frames on hover when the storyboard request fails", async () => {
    useInput("mouse")
    vi.spyOn(attachmentsApi, "ensureStoryboard").mockRejectedValue(new Error("offline"))
    await openVideo()
    await waitFor(() => expect(attachmentsApi.ensureStoryboard).toHaveBeenCalled())
    const createElement = vi.spyOn(document, "createElement")

    fireEvent.pointerMove(scrubWrap(), { pointerType: "mouse", clientX: WIDTH / 2 })
    expect({
      sprite: spriteFrame(),
      decoders: createElement.mock.calls.filter(([tag]) => tag === "video").length,
    }).toEqual({ sprite: null, decoders: 1 })
  })
})
