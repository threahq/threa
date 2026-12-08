import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { useState } from "react"
import { render, screen, waitFor, act } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { MediaGalleryProvider } from "@/contexts"
import { attachmentsApi } from "@/api"
import { AttachmentList } from "@/components/timeline/attachment-list"
import * as useMobileModule from "@/hooks/use-mobile"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as touchCapableModule from "@/hooks/use-touch-capable"
import type { AttachmentSummary } from "@threahq/types"

const WIDTH = 400
const mockGetDownloadUrl = vi.fn()
let offsetWidthSpy: PropertyDescriptor | undefined

beforeEach(() => {
  vi.restoreAllMocks()
  mockGetDownloadUrl.mockReset()
  mockGetDownloadUrl.mockResolvedValue("https://example.com/img")
  vi.spyOn(attachmentsApi, "getDownloadUrl").mockImplementation(
    (...args: Parameters<typeof attachmentsApi.getDownloadUrl>) => mockGetDownloadUrl(...args)
  )
  // The gallery's swipe strip carousel renders for an active touch input and
  // animates whenever touch is available; it still needs a real measured width
  // to position.
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("touch")
  vi.spyOn(touchCapableModule, "useTouchCapable").mockReturnValue(true)
  vi.spyOn(useMobileModule, "useIsMobile").mockReturnValue(true)
  offsetWidthSpy = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => WIDTH })
})

afterEach(() => {
  if (offsetWidthSpy) Object.defineProperty(HTMLElement.prototype, "offsetWidth", offsetWidthSpy)
})

const img = (id: string, filename: string): AttachmentSummary => ({
  id,
  filename,
  mimeType: "image/png",
  sizeBytes: 1024,
})

function stripTransform(): string {
  const dialog = screen.getByRole("dialog")
  const strip = dialog.querySelector<HTMLElement>('div[style*="will-change"]')
  if (!strip) throw new Error("mobile strip not found")
  return strip.style.transform
}

describe("MediaGallery mobile strip positioning across reopen", () => {
  it("should keep the selected image and strip aligned when an earlier slide is removed", async () => {
    const user = userEvent.setup()
    function EditableAttachments() {
      const [attachments, setAttachments] = useState([
        img("img_1", "photo1.png"),
        img("img_2", "photo2.png"),
        img("img_3", "photo3.png"),
      ])
      return (
        <>
          <button onClick={() => setAttachments((items) => items.slice(1))}>Remove first image</button>
          <AttachmentList attachments={attachments} workspaceId="ws_1" />
        </>
      )
    }
    const router = createMemoryRouter(
      [
        {
          path: "/s",
          element: (
            <MediaGalleryProvider>
              <EditableAttachments />
            </MediaGalleryProvider>
          ),
        },
      ],
      { initialEntries: ["/s"] }
    )
    render(<RouterProvider router={router} />)

    await user.click(await screen.findByRole("button", { name: /photo2\.png/i }))
    await waitFor(() => expect(stripTransform()).toBe(`translateX(${-WIDTH}px)`))

    await act(async () => {
      screen.getByRole("button", { name: "Remove first image", hidden: true }).click()
    })

    expect(await screen.findByText("1 / 2")).toBeInTheDocument()
    expect(stripTransform()).toBe("translateX(0px)")
    expect(router.state.location.search).toBe("?media=img_2")
  })
})
