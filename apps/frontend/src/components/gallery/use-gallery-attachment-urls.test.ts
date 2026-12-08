import { beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import * as api from "@/api"
import { useGalleryAttachmentUrls } from "./use-gallery-attachment-urls"

beforeEach(() => {
  vi.restoreAllMocks()
})

describe("useGalleryAttachmentUrls", () => {
  it("requests the processed variant for a video", async () => {
    const spy = vi.spyOn(api.attachmentsApi, "getDownloadUrl").mockResolvedValue("https://cdn/processed.mp4")
    const { result } = renderHook(() => useGalleryAttachmentUrls("ws_1", "att_v", "video"))

    await waitFor(() => expect(result.current.get("att_v")).toBe("https://cdn/processed.mp4"))
    expect(spy).toHaveBeenCalledWith("ws_1", "att_v", { variant: "processed" })
  })

  it("falls back to raw bytes when the processed variant 404s", async () => {
    vi.spyOn(api.attachmentsApi, "getDownloadUrl").mockImplementation(
      async (_ws: string, _id: string, opts?: { variant?: string }) => {
        if (opts?.variant === "processed") throw new Error("no processed variant")
        return "https://cdn/raw.mp4"
      }
    )
    const { result } = renderHook(() => useGalleryAttachmentUrls("ws_1", "att_v", "video"))

    await waitFor(() => expect(result.current.get("att_v")).toBe("https://cdn/raw.mp4"))
  })

  it("should resolve the URL again when the gallery reopens, so an expired presigned URL is never reused", async () => {
    const spy = vi
      .spyOn(api.attachmentsApi, "getDownloadUrl")
      .mockResolvedValueOnce("https://cdn/doc.pdf?sig=first")
      .mockResolvedValueOnce("https://cdn/doc.pdf?sig=second")
    const { result, rerender } = renderHook(({ id }) => useGalleryAttachmentUrls("ws_1", id, "document"), {
      initialProps: { id: "att_d" as string | null },
    })

    await waitFor(() => expect(result.current.get("att_d")).toBe("https://cdn/doc.pdf?sig=first"))
    rerender({ id: null })
    rerender({ id: "att_d" })

    await waitFor(() => expect(result.current.get("att_d")).toBe("https://cdn/doc.pdf?sig=second"))
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
