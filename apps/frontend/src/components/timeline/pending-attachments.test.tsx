import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react"
import { toast } from "sonner"
import { PendingAttachments } from "./pending-attachments"
import type { PendingAttachment } from "@/hooks/use-attachments"
import * as uploadManager from "@/lib/uploads/upload-manager"
import * as usePointerModule from "@/hooks/use-pointer"

function attachment(overrides: Partial<PendingAttachment> = {}): PendingAttachment {
  return {
    id: "attach_img",
    filename: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 2048,
    status: "uploaded",
    previewUrl: "blob:preview-1",
    ...overrides,
  }
}

describe("PendingAttachments", () => {
  it("makes a pdf upload previewable from local bytes", () => {
    render(
      <PendingAttachments
        attachments={[
          attachment({ id: "attach_pdf", filename: "report.pdf", mimeType: "application/pdf", previewUrl: "blob:pdf" }),
        ]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
      />
    )

    expect(screen.getByText("report.pdf")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Preview report.pdf" })).toBeInTheDocument()
  })

  it("offers an in-place retry on a retryable failed chip", () => {
    const retrySpy = vi.spyOn(uploadManager, "retryUpload").mockResolvedValue(undefined)
    render(
      <PendingAttachments
        attachments={[attachment({ status: "error", error: "Network error during upload", canRetry: true })]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
      />
    )

    expect(screen.getByText("Retry")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "Retry upload of screenshot.png" }))
    expect(retrySpy).toHaveBeenCalledWith("attach_img")
    retrySpy.mockRestore()
  })

  it("resumes a paused chip from the file picker and toasts only when the picked file differs", async () => {
    const resume = vi.spyOn(uploadManager, "resumeUploadWithFile").mockResolvedValue("mismatch")
    const toastError = vi.spyOn(toast, "error").mockReturnValue("" as ReturnType<typeof toast.error>)
    render(
      <PendingAttachments
        attachments={[
          attachment({
            id: "attach_big",
            filename: "big.bin",
            mimeType: "application/zip",
            status: "paused",
            previewUrl: undefined,
          }),
        ]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
      />
    )

    expect(screen.getByText("Resume")).toBeInTheDocument()
    const clickPicker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(() => {})
    fireEvent.click(screen.getByRole("button", { name: "Resume upload of big.bin" }))
    const picker = document.body.querySelector<HTMLInputElement>('input[type="file"]')!
    const wrong = new File(["x"], "big.bin")
    fireEvent.change(picker, { target: { files: [wrong] } })
    await waitFor(() => expect(toastError).toHaveBeenCalled())

    expect({
      resumed: resume.mock.calls,
      picked: clickPicker.mock.calls.length,
      toast: toastError.mock.calls,
      pickerLeftInDocument: document.body.contains(picker),
    }).toEqual({
      resumed: [["attach_big", wrong]],
      picked: 1,
      toast: [["That's a different file", { description: "Pick big.bin to continue this upload." }]],
      pickerLeftInDocument: false,
    })
    clickPicker.mockRestore()
    resume.mockRestore()
    toastError.mockRestore()
  })

  it("keeps remove-only recovery for a reservation failure (nothing to retry against)", () => {
    render(
      <PendingAttachments
        attachments={[attachment({ status: "error", error: "Internal server error", canRetry: false })]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
      />
    )

    expect(screen.getByText("Failed")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Retry upload/ })).not.toBeInTheDocument()
  })

  it.each([
    ["a thumbnail with a preview", 1024 * 1024, true],
    ["a plain chip", 150 * 1024 * 1024, false],
  ] as const)("should show a reloaded draft image as %s when it is %i bytes", (_case, sizeBytes, renderable) => {
    const { container } = render(
      <PendingAttachments
        attachments={[attachment({ sizeBytes, previewUrl: undefined })]}
        onRemove={vi.fn()}
        workspaceId="ws_1"
      />
    )

    expect({
      thumbnail: !!container.querySelector('img[src*="variant=thumbnail"]'),
      preview: !!screen.queryByRole("button", { name: "Preview screenshot.png" }),
    }).toEqual({ thumbnail: renderable, preview: renderable })
  })

  it("clicking the × during upload cancels the transfer, not the remove path", () => {
    const onRemove = vi.fn()
    const onCancelUpload = vi.fn()
    render(
      <PendingAttachments
        attachments={[attachment({ status: "uploading" })]}
        onRemove={onRemove}
        onCancelUpload={onCancelUpload}
        workspaceId="ws_1"
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "Cancel upload of screenshot.png" }))
    expect(onCancelUpload).toHaveBeenCalledWith("attach_img")
    expect(onRemove).not.toHaveBeenCalled()
  })
})

const files = [
  attachment({ id: "attach_ok", filename: "ok.png", previewUrl: "blob:ok" }),
  attachment({ id: "attach_up", filename: "up.png", status: "uploading", progress: 0.4, previewUrl: "blob:up" }),
  attachment({
    id: "attach_net",
    filename: "net.txt",
    mimeType: "text/plain",
    status: "error",
    error: "Network error during upload",
    canRetry: true,
    previewUrl: undefined,
  }),
  attachment({
    id: "attach_dead",
    filename: "dead.txt",
    mimeType: "text/plain",
    status: "error",
    error: "size mismatch",
    canRetry: false,
    previewUrl: undefined,
  }),
]

describe("mobile rollup and drawer", () => {
  beforeEach(() => {
    vi.spyOn(usePointerModule, "useIsMobileOrCoarse").mockReturnValue(true)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("summarizes the tray in one line and bulk-retries only the retryable failures", () => {
    const retrySpy = vi.spyOn(uploadManager, "retryUpload").mockResolvedValue(undefined)
    render(<PendingAttachments attachments={files} onRemove={vi.fn()} workspaceId="ws_1" />)

    const summary = screen.getByRole("button", { name: "Show all attachments" })
    expect(summary).toHaveTextContent(/4 files/)
    expect(summary).toHaveTextContent(/1 uploading/)
    expect(summary).toHaveTextContent(/2 failed/)

    // The button carries the retryable count, not "all" — the failed tally
    // includes terminal failures a retry can never fix.
    fireEvent.click(screen.getByRole("button", { name: "Retry 1" }))
    expect(retrySpy.mock.calls.map((call) => call[0])).toEqual(["attach_net"])
  })

  it("opens the drawer with full filenames, live status, and per-row recovery", () => {
    const retrySpy = vi.spyOn(uploadManager, "retryUpload").mockResolvedValue(undefined)
    const onRemove = vi.fn()
    render(<PendingAttachments attachments={files} onRemove={onRemove} workspaceId="ws_1" />)

    fireEvent.click(screen.getByRole("button", { name: "Show all attachments" }))
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("Uploading — 40%")).toBeInTheDocument()
    expect(within(dialog).getByText("Network error during upload")).toBeInTheDocument()
    expect(within(dialog).getByText("size mismatch")).toBeInTheDocument()

    // A terminal failure gets remove-only recovery; the network-class one retries.
    expect(within(dialog).queryByRole("button", { name: "Retry upload of dead.txt" })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry upload of net.txt" }))
    expect(retrySpy).toHaveBeenCalledWith("attach_net")

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove failed" }))
    expect(onRemove.mock.calls.map((call) => call[0])).toEqual(["attach_net", "attach_dead"])
  })

  it("cancels an in-flight upload from its drawer row instead of removing it", () => {
    const onRemove = vi.fn()
    const onCancelUpload = vi.fn()
    render(
      <PendingAttachments attachments={files} onRemove={onRemove} onCancelUpload={onCancelUpload} workspaceId="ws_1" />
    )

    fireEvent.click(screen.getByRole("button", { name: "Show all attachments" }))
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel upload of up.png" }))
    expect(onCancelUpload).toHaveBeenCalledWith("attach_up")
    expect(onRemove).not.toHaveBeenCalled()
  })
})
