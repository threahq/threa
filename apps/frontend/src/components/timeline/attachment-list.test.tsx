import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, fireEvent, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { MediaGalleryProvider } from "@/contexts"
import { attachmentsApi } from "@/api"
import { API_BASE } from "@/api/client"
import { AttachmentList } from "./attachment-list"
import { AttachmentProvider } from "@/lib/markdown/attachment-context"
import { MARKDOWN_RENDER_MAX_BYTES, TEXT_PREVIEW_MAX_BYTES } from "@/lib/attachment-kind"
import * as xhrTransport from "@/lib/uploads/xhr-upload"
import * as uploadManager from "@/lib/uploads/upload-manager"
import { startUpload, resetUploadManager } from "@/lib/uploads/upload-manager"
import { ATTACHMENT_PROCESSING_MAX_BYTES, type AttachmentSummary } from "@threahq/types"

const mockGetDownloadUrl = vi.fn()

beforeEach(() => {
  vi.restoreAllMocks()
  resetUploadManager()
  mockGetDownloadUrl.mockReset()
  mockGetDownloadUrl.mockResolvedValue("https://example.com/download")
  vi.spyOn(attachmentsApi, "getDownloadUrl").mockImplementation(
    (...args: Parameters<typeof attachmentsApi.getDownloadUrl>) => mockGetDownloadUrl(...args)
  )
})

function Wrapper({ children }: { children: React.ReactNode }) {
  return (
    <MemoryRouter>
      <MediaGalleryProvider>{children}</MediaGalleryProvider>
    </MemoryRouter>
  )
}

const renderOpts = { wrapper: Wrapper }

describe("AttachmentList", () => {
  const workspaceId = "ws_123"

  const createAttachment = (overrides: Partial<AttachmentSummary> = {}): AttachmentSummary => ({
    id: "attach_abc123",
    filename: "document.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
    ...overrides,
  })

  describe("rendering", () => {
    it("should render nothing when attachments is empty", () => {
      const { container } = render(<AttachmentList attachments={[]} workspaceId={workspaceId} />, renderOpts)
      expect(container.firstChild).toBeNull()
    })

    it("should render nothing when attachments is undefined", () => {
      const { container } = render(
        <AttachmentList attachments={undefined as unknown as AttachmentSummary[]} workspaceId={workspaceId} />,
        renderOpts
      )
      expect(container.firstChild).toBeNull()
    })

    it("should render file attachment with filename", () => {
      const attachment = createAttachment({ filename: "report.pdf" })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("report.pdf")).toBeInTheDocument()
    })

    it("should render multiple file attachments", () => {
      const attachments = [
        createAttachment({ id: "1", filename: "file1.pdf" }),
        createAttachment({ id: "2", filename: "file2.txt", mimeType: "text/plain" }),
      ]
      render(<AttachmentList attachments={attachments} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("file1.pdf")).toBeInTheDocument()
      expect(screen.getByText("file2.txt")).toBeInTheDocument()
    })

    it("should render image attachments as thumbnails", () => {
      const attachment = createAttachment({
        id: "img_1",
        filename: "photo.png",
        mimeType: "image/png",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      // Inline view renders the stable thumbnail-variant content URL
      // synchronously — no presign request before the <img> has a src.
      const image = screen.getByAltText("photo.png")
      expect(image).toHaveAttribute(
        "src",
        `${API_BASE}/api/workspaces/${workspaceId}/attachments/img_1/content?variant=thumbnail`
      )
      expect(mockGetDownloadUrl).not.toHaveBeenCalled()
    })

    it("should show a lone wide image whole, and crop only when it shares the strip", () => {
      const wide = createAttachment({
        id: "img_wide",
        filename: "banner.png",
        mimeType: "image/png",
        width: 2000,
        height: 190,
      })
      const square = createAttachment({
        id: "img_sq",
        filename: "sq.png",
        mimeType: "image/png",
        width: 500,
        height: 500,
      })
      const tileBox = () => {
        const { width, height, maxWidth, minHeight, aspectRatio } = screen.getByRole("button", {
          name: "banner.png",
        }).style
        return { width, height, maxWidth, minHeight, aspectRatio }
      }
      const fit = () => screen.getByAltText("banner.png").classList.contains("object-scale-down")

      const { rerender } = render(<AttachmentList attachments={[wide]} workspaceId={workspaceId} />, renderOpts)
      expect({ box: tileBox(), wholeImage: fit() }).toEqual({
        box: { width: "400px", height: "", maxWidth: "100%", minHeight: "48px", aspectRatio: "400 / 48" },
        wholeImage: true,
      })

      rerender(<AttachmentList attachments={[wide, square]} workspaceId={workspaceId} />)
      expect({ box: tileBox(), wholeImage: fit() }).toEqual({
        box: { width: "320px", height: "128px", maxWidth: "", minHeight: "", aspectRatio: "" },
        wholeImage: false,
      })
    })

    it("should defer image hydration when requested", () => {
      const attachment = createAttachment({
        id: "img_1",
        filename: "photo.png",
        mimeType: "image/png",
      })
      const { rerender } = render(
        <AttachmentList attachments={[attachment]} workspaceId={workspaceId} deferHydration={true} />,
        renderOpts
      )

      expect(screen.queryByAltText("photo.png")).not.toBeInTheDocument()

      rerender(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} deferHydration={false} />)

      expect(screen.getByAltText("photo.png")).toBeInTheDocument()
    })

    it("should separate images and files into different groups", async () => {
      const attachments = [
        createAttachment({ id: "1", filename: "photo.jpg", mimeType: "image/jpeg" }),
        createAttachment({ id: "2", filename: "doc.pdf", mimeType: "application/pdf" }),
      ]
      render(<AttachmentList attachments={attachments} workspaceId={workspaceId} />, renderOpts)

      await waitFor(() => {
        expect(screen.getByAltText("photo.jpg")).toBeInTheDocument()
      })
      expect(screen.getByText("doc.pdf")).toBeInTheDocument()
    })

    it("should not render a thumbnail while videos are processing", () => {
      const attachment = createAttachment({
        id: "video_1",
        filename: "clip.mov",
        mimeType: "video/quicktime",
        processingStatus: "processing",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("Processing...")).toBeInTheDocument()
      expect(screen.queryByAltText("clip.mov")).not.toBeInTheDocument()
    })

    it("should render skipped videos without a thumbnail src", () => {
      const attachment = createAttachment({
        id: "video_1",
        filename: "clip.mov",
        mimeType: "video/quicktime",
        processingStatus: "skipped",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByRole("button", { name: "clip.mov" })).toBeInTheDocument()
      // A skipped transcode has no thumbnail object — the variant URL would
      // fall through to raw video bytes, which an <img> can't render.
      expect(screen.getByAltText("clip.mov")).not.toHaveAttribute("src")
    })

    it("should render the thumbnail content URL for completed videos", () => {
      const attachment = createAttachment({
        id: "video_1",
        filename: "clip.mov",
        mimeType: "video/quicktime",
        processingStatus: "completed",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByAltText("clip.mov")).toHaveAttribute(
        "src",
        `${API_BASE}/api/workspaces/${workspaceId}/attachments/video_1/content?variant=thumbnail`
      )
    })
  })

  describe("file size formatting", () => {
    it("should display bytes for small files", () => {
      const attachment = createAttachment({ sizeBytes: 500 })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("500 B")).toBeInTheDocument()
    })

    it("should display KB for files over 1KB", () => {
      const attachment = createAttachment({ sizeBytes: 2048 })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("2.0 KB")).toBeInTheDocument()
    })

    it("should display MB for files over 1MB", () => {
      const attachment = createAttachment({ sizeBytes: 5 * 1024 * 1024 })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("5.0 MB")).toBeInTheDocument()
    })

    it("should display fractional KB", () => {
      const attachment = createAttachment({ sizeBytes: 1536 }) // 1.5 KB
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("1.5 KB")).toBeInTheDocument()
    })
  })

  describe("file download", () => {
    it("should trigger download when a non-previewable file is clicked", async () => {
      const attachment = createAttachment({ mimeType: "application/zip", filename: "bundle.zip" })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      // Set up download mocks after render to avoid interfering with React
      const originalCreateElement = document.createElement.bind(document)
      const clickSpy = vi.fn()
      vi.spyOn(document, "createElement").mockImplementation((tagName: string) => {
        const element = originalCreateElement(tagName)
        if (tagName === "a") {
          element.click = clickSpy
        }
        return element
      })

      const button = screen.getByRole("button")
      fireEvent.click(button)

      await waitFor(() => {
        expect(clickSpy).toHaveBeenCalled()
      })
    })

    it("should open PDF in the media gallery instead of downloading it", async () => {
      const user = userEvent.setup()
      const attachment = createAttachment({ mimeType: "application/pdf", filename: "report.pdf" })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      const button = screen.getByRole("button", { name: /report\.pdf/i })
      await user.click(button)

      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeInTheDocument()
      })
    })

    it("should open a text file in the media gallery instead of downloading it", async () => {
      const user = userEvent.setup()
      const attachment = createAttachment({ mimeType: "text/plain", filename: "notes.txt" })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      const button = screen.getByRole("button", { name: /notes\.txt/i })
      await user.click(button)

      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeInTheDocument()
      })
    })
  })

  describe("body-inline attachments", () => {
    const inlineLink = (a: AttachmentSummary) =>
      `[${a.filename}](attachment:${a.id} "threa-attachment:filename=${a.filename}&mimeType=${encodeURIComponent(a.mimeType)}&sizeBytes=${a.sizeBytes}&display=inline")`
    const renderList = ({
      attachments,
      contentMarkdown,
      url = "/",
    }: {
      attachments: AttachmentSummary[]
      contentMarkdown: string
      url?: string
    }) =>
      render(
        <MemoryRouter initialEntries={[url]}>
          <MediaGalleryProvider>
            <AttachmentProvider workspaceId={workspaceId} attachments={attachments} contentMarkdown={contentMarkdown}>
              <AttachmentList attachments={attachments} workspaceId={workspaceId} />
            </AttachmentProvider>
          </MediaGalleryProvider>
        </MemoryRouter>
      )
    const inlineImage = createAttachment({ id: "img_inline", filename: "inline.png", mimeType: "image/png" })
    const stripImage = createAttachment({ id: "img_strip", filename: "strip.png", mimeType: "image/png" })

    it("should hide only the tile when an image is rendered inline in the body", () => {
      renderList({ attachments: [inlineImage, stripImage], contentMarkdown: `see ${inlineLink(inlineImage)}` })

      expect(screen.queryByRole("button", { name: "inline.png" })).not.toBeInTheDocument()
      expect(screen.getByRole("button", { name: "strip.png" })).toBeInTheDocument()
    })

    it("should keep a non-image tile when its reference has inline display", () => {
      const zip = createAttachment({ id: "file_inline", filename: "notes.zip", mimeType: "application/zip" })
      renderList({ attachments: [zip], contentMarkdown: inlineLink(zip) })

      expect(screen.getByText("notes.zip")).toBeInTheDocument()
    })

    it("should keep the placeholder tile while an inline image is still uploading", () => {
      const uploading: AttachmentSummary = { ...inlineImage, safetyStatus: "pending_upload" }
      renderList({ attachments: [uploading], contentMarkdown: inlineLink(uploading) })

      expect(screen.getByText("Uploading…")).toBeInTheDocument()
    })

    it("should open the gallery when the media param names a hidden inline image", async () => {
      renderList({
        attachments: [inlineImage, stripImage],
        contentMarkdown: inlineLink(inlineImage),
        url: "/?media=img_inline",
      })

      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeInTheDocument()
      })
      expect(screen.getByText("1 / 2")).toBeInTheDocument()
    })
  })

  describe("image lightbox", () => {
    it("should open lightbox when image is clicked", async () => {
      const user = userEvent.setup()
      const attachment = createAttachment({
        id: "img_1",
        filename: "photo.png",
        mimeType: "image/png",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      const imageButton = await screen.findByRole("button", { name: /photo\.png/i })

      await user.click(imageButton)

      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeInTheDocument()
      })
    })

    it("should open the lightbox on the clicked image, not the first", async () => {
      const user = userEvent.setup()
      const attachments = [
        createAttachment({ id: "img_1", filename: "photo1.png", mimeType: "image/png" }),
        createAttachment({ id: "img_2", filename: "photo2.png", mimeType: "image/png" }),
        createAttachment({ id: "img_3", filename: "photo3.png", mimeType: "image/png" }),
      ]
      render(<AttachmentList attachments={attachments} workspaceId={workspaceId} />, renderOpts)

      const thirdImage = await screen.findByRole("button", { name: /photo3\.png/i })
      await user.click(thirdImage)

      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeInTheDocument()
      })
      // Counter is "<index+1> / <total>" — clicking the third image must land on 3.
      expect(screen.getByText("3 / 3")).toBeInTheDocument()
    })

    it("should close lightbox when close button is clicked", async () => {
      const user = userEvent.setup()
      const attachment = createAttachment({
        id: "img_1",
        filename: "photo.png",
        mimeType: "image/png",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      const imageButton = await screen.findByRole("button", { name: /photo\.png/i })

      await user.click(imageButton)

      await waitFor(() => {
        expect(screen.getByRole("dialog")).toBeInTheDocument()
      })

      // DialogContent renders its own close button; use the first.
      const closeButtons = screen.getAllByRole("button", { name: /close/i })
      await user.click(closeButtons[0])

      await waitFor(() => {
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
      })
    })
  })

  describe("error handling", () => {
    it("should show error state when image fails to load", async () => {
      const attachment = createAttachment({
        id: "img_1",
        filename: "broken.png",
        mimeType: "image/png",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      fireEvent.error(screen.getByAltText("broken.png"))

      expect(await screen.findByText(/Failed to load image/)).toBeInTheDocument()
    })

    it("retries a failed image load when connectivity returns", async () => {
      const attachment = createAttachment({
        id: "img_1",
        filename: "blip.png",
        mimeType: "image/png",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      fireEvent.error(screen.getByAltText("blip.png"))
      expect(await screen.findByText(/Failed to load image/)).toBeInTheDocument()

      fireEvent(window, new Event("online"))

      expect(await screen.findByAltText("blip.png")).toBeInTheDocument()
      expect(screen.queryByText(/Failed to load image/)).not.toBeInTheDocument()
    })

    it("retries a failed image load on tap", async () => {
      const user = userEvent.setup()
      const attachment = createAttachment({
        id: "img_1",
        filename: "tap.png",
        mimeType: "image/png",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      fireEvent.error(screen.getByAltText("tap.png"))
      await user.click(await screen.findByRole("button", { name: /tap to retry/i }))

      expect(await screen.findByAltText("tap.png")).toBeInTheDocument()
    })
  })

  describe("reserved uploads still settling", () => {
    it("renders a still-uploading attachment as an inert status chip, not a broken preview", () => {
      const attachment = createAttachment({
        id: "attach_pending",
        filename: "photo.png",
        mimeType: "image/png",
        safetyStatus: "pending_upload",
        uploadStatus: "reserved",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("Uploading…")).toBeInTheDocument()
      // Its bytes may not exist yet — no image element must be attempted.
      expect(screen.queryByAltText("photo.png")).not.toBeInTheDocument()
    })

    it("renders a scanning attachment as a status chip", () => {
      const attachment = createAttachment({ id: "attach_scan", safetyStatus: "pending_scan" })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("Scanning…")).toBeInTheDocument()
    })

    it("renders a failed upload visibly instead of an eternal spinner", () => {
      const attachment = createAttachment({
        id: "attach_dead",
        safetyStatus: "pending_upload",
        uploadStatus: "failed",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("Upload failed")).toBeInTheDocument()
      expect(screen.queryByText("Uploading…")).not.toBeInTheDocument()
    })

    it("renders a quarantined attachment as blocked", () => {
      const attachment = createAttachment({ id: "attach_bad", safetyStatus: "quarantined" })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect(screen.getByText("Blocked by malware scan")).toBeInTheDocument()
    })

    it("offers a retry when this device still holds the failed upload's bytes", async () => {
      vi.spyOn(attachmentsApi, "reserve").mockResolvedValue({
        attachment: { id: "attach_local_fail" } as never,
        upload: { method: "POST", url: "/x", field: "file" },
      })
      vi.spyOn(attachmentsApi, "reportUploadFailure").mockResolvedValue(undefined)
      const xhr = vi.spyOn(xhrTransport, "xhrUpload").mockResolvedValue({ status: 503, body: null })

      // A real local job whose network retry budget ran out.
      vi.useFakeTimers()
      const job = startUpload(workspaceId, new File(["bytes"], "local.bin", { type: "application/octet-stream" }))
      await vi.waitFor(() => expect(xhr).toHaveBeenCalledTimes(1))
      await vi.advanceTimersByTimeAsync(30_000)
      vi.useRealTimers()
      await waitFor(() => expect(uploadManager.findUploadJob(job.jobId)?.status).toBe("error"))
      xhr.mockResolvedValueOnce({ status: 201, body: {} })

      const attachment = createAttachment({
        id: "attach_local_fail",
        filename: "local.bin",
        safetyStatus: "pending_upload",
        uploadStatus: "failed",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      const retry = await screen.findByRole("button", { name: /Upload failed — retry/ })
      fireEvent.click(retry)
      await waitFor(() => expect(xhr).toHaveBeenCalledTimes(5))
    })

    it("should not offer a retry when the upload was rejected for good", () => {
      vi.spyOn(uploadManager, "getUploadJobByAttachmentId").mockReturnValue({
        jobId: "job_rejected",
        workspaceId,
        attachmentId: "attach_rejected",
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 40 * 1024 * 1024,
        e2e: false,
        status: "error",
        error: "Upload rejected (400)",
        retryable: false,
        progress: 0,
        released: true,
      })
      const attachment = createAttachment({
        id: "attach_rejected",
        filename: "big.bin",
        safetyStatus: "pending_upload",
        uploadStatus: "failed",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect({
        retry: !!screen.queryByRole("button", { name: /Upload failed — retry/ }),
        failed: !!screen.queryByText("Upload failed"),
      }).toEqual({ retry: false, failed: true })
    })

    it("offers a resume, not a failure, when a multipart upload lost its bytes to a reload", async () => {
      vi.spyOn(uploadManager, "getUploadJobByAttachmentId").mockReturnValue({
        jobId: "job_paused",
        workspaceId,
        attachmentId: "attach_paused",
        filename: "big.bin",
        mimeType: "application/octet-stream",
        sizeBytes: 40 * 1024 * 1024,
        e2e: false,
        status: "needs_file",
        progress: 0,
      } as uploadManager.UploadJob)
      const attachment = createAttachment({
        id: "attach_paused",
        filename: "big.bin",
        mimeType: "application/octet-stream",
        safetyStatus: "pending_upload",
        uploadStatus: "reserved",
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect({
        resume: !!screen.queryByRole("button", { name: "Resume upload of big.bin" }),
        paused: !!screen.queryByText("Upload paused"),
        failed: !!screen.queryByText("Upload failed"),
      }).toEqual({ resume: true, paused: true, failed: false })
    })
  })

  describe("documents over their preview cap", () => {
    it.each([
      ["application/pdf", "report.pdf", 1024 * 1024, true],
      ["application/pdf", "report.pdf", 40 * 1024 * 1024, true],
      ["application/pdf", "report.pdf", 150 * 1024 * 1024, false],
      ["text/plain", "server.log", TEXT_PREVIEW_MAX_BYTES, true],
      ["text/plain", "server.log", TEXT_PREVIEW_MAX_BYTES + 1, false],
      ["text/csv", "rows.csv", 40 * 1024 * 1024, false],
      ["text/markdown", "notes.md", MARKDOWN_RENDER_MAX_BYTES + 1, true],
      ["text/markdown", "notes.md", TEXT_PREVIEW_MAX_BYTES + 1, false],
      ["text/html", "page.html", TEXT_PREVIEW_MAX_BYTES + 1, false],
    ] as const)(
      "should open %s %s in the gallery only when it is %i bytes",
      async (mimeType, filename, sizeBytes, opens) => {
        const user = userEvent.setup()
        render(
          <AttachmentList
            attachments={[createAttachment({ mimeType, filename, sizeBytes })]}
            workspaceId={workspaceId}
          />,
          renderOpts
        )

        await user.click(screen.getByRole("button", { name: new RegExp(filename.replace(".", "\\.")) }))

        if (opens) await screen.findByRole("dialog")
        else await waitFor(() => expect(mockGetDownloadUrl).toHaveBeenCalled())
        expect({ gallery: !!screen.queryByRole("dialog") }).toEqual({ gallery: opens })
      }
    )
  })

  describe("images over the processing cap", () => {
    it("renders as a downloadable file tile, never a thumbnail", () => {
      const attachment = createAttachment({
        id: "img_huge",
        filename: "huge.png",
        mimeType: "image/png",
        sizeBytes: ATTACHMENT_PROCESSING_MAX_BYTES + 1,
      })
      render(<AttachmentList attachments={[attachment]} workspaceId={workspaceId} />, renderOpts)

      expect({
        thumbnail: !!screen.queryByAltText("huge.png"),
        tile: !!screen.queryByRole("button", { name: /huge\.png/ }),
      }).toEqual({ thumbnail: false, tile: true })
    })
  })
})
