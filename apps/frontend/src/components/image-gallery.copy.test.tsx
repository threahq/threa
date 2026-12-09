import { describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import * as attachmentText from "@/api/attachment-text"
import { MediaGallery } from "./image-gallery"

describe("MediaGallery copy", () => {
  it("should toast when copying a text document fails", async () => {
    vi.spyOn(attachmentText, "fetchAttachmentText").mockRejectedValue(new Error("HTTP 500"))
    const toastError = vi.spyOn(toast, "error")
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <MediaGallery
            isOpen
            onClose={vi.fn()}
            items={[{ type: "text", url: "/files/notes.txt", filename: "notes.txt", attachmentId: "att_1" }]}
            initialIndex={0}
            workspaceId="ws_1"
          />
        </TooltipProvider>
      </QueryClientProvider>
    )

    await userEvent.click(await screen.findByRole("button", { name: "Copy text" }))

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Failed to copy text"))
  })
})
