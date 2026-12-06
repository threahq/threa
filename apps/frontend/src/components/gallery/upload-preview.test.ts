import { describe, it, expect } from "vitest"
import type { GalleryItem } from "@/components/image-gallery"
import { buildPendingGalleryItem, uploadGalleryType } from "./upload-preview"
import { isPendingGalleryId } from "./pending-gallery-id"

// One representative uploaded file per gallery type — keyed on GalleryItem["type"]
// so adding a new gallery type is a COMPILE error here until someone decides
// whether an uploaded file previews as it (a fixture) or can never be one (null).
// This is the drift guard: the composer's previewable set can't fall behind the
// gallery's renderable set without failing this file.
const FIXTURE_BY_TYPE: Record<GalleryItem["type"], { mimeType: string; filename: string } | null> = {
  image: { mimeType: "image/png", filename: "shot.png" },
  video: { mimeType: "video/mp4", filename: "clip.mp4" },
  // Link-preview iframe — no attachment bytes, so it can never come from an upload.
  "video-embed": null,
  // Opens in the gallery only from a sent message; an upload keeps its plain chip.
  audio: null,
  pdf: { mimeType: "application/pdf", filename: "report.pdf" },
  markdown: { mimeType: "text/markdown", filename: "notes.md" },
  html: { mimeType: "text/html", filename: "page.html" },
  text: { mimeType: "text/plain", filename: "log.txt" },
}

const ALL_TYPES = Object.keys(FIXTURE_BY_TYPE) as GalleryItem["type"][]

const MIB = 1024 * 1024

function classify(a: { mimeType: string; filename: string; sizeBytes?: number | null }) {
  return uploadGalleryType({ sizeBytes: 64 * 1024, ...a })
}

describe("uploadGalleryType", () => {
  it.each([
    ["image", 1 * MIB],
    [null, 150 * MIB],
  ] as const)("should classify an image as %s when it is %i bytes", (type, sizeBytes) => {
    expect(classify({ mimeType: "image/png", filename: "shot.png", sizeBytes })).toBe(type)
  })

  it.each([
    ["pdf", 1 * MIB],
    [null, 150 * MIB],
  ] as const)("should classify a pdf as %s when it is %i bytes", (type, sizeBytes) => {
    expect(classify({ mimeType: "application/pdf", filename: "report.pdf", sizeBytes })).toBe(type)
  })

  it("should keep a video over the processing cap previewable when it is 150 MiB", () => {
    expect(classify({ mimeType: "video/mp4", filename: "clip.mp4", sizeBytes: 150 * MIB })).toBe("video")
  })

  for (const type of ALL_TYPES) {
    const fixture = FIXTURE_BY_TYPE[type]
    if (fixture) {
      it(`classifies a ${type} upload`, () => {
        expect(classify(fixture)).toBe(type)
      })
    } else {
      it(`never produces ${type} from an upload`, () => {
        const producible = ALL_TYPES.map((t) => FIXTURE_BY_TYPE[t])
          .filter((f): f is NonNullable<typeof f> => f !== null)
          .map((f) => classify(f))
        expect(producible).not.toContain(type)
      })
    }
  }

  it("returns null for non-previewable files", () => {
    expect(classify({ mimeType: "application/zip", filename: "archive.zip" })).toBeNull()
    expect(classify({ mimeType: "application/octet-stream", filename: "data.bin" })).toBeNull()
  })

  it("classifies by extension when the mime is octet-stream", () => {
    expect(classify({ mimeType: "application/octet-stream", filename: "clip.mov" })).toBe("video")
    expect(classify({ mimeType: "application/octet-stream", filename: "report.pdf" })).toBe("pdf")
    expect(classify({ mimeType: "application/octet-stream", filename: "index.ts" })).toBe("text")
  })

  it("treats a .ts file as text, not an mp2t video", () => {
    expect(classify({ mimeType: "video/mp2t", filename: "module.ts" })).toBe("text")
  })

  it("normalizes mixed-case and parameterized image mimes (server-restored records)", () => {
    expect(classify({ mimeType: "Image/PNG", filename: "shot.png" })).toBe("image")
    expect(classify({ mimeType: "image/png; charset=binary", filename: "shot.png" })).toBe("image")
  })
})

describe("buildPendingGalleryItem", () => {
  it("builds an image item that self-thumbnails, tagged with the pending sentinel", () => {
    const item = buildPendingGalleryItem("image", "blob:x", "shot.png", "blob:x")
    expect(item).toMatchObject({ type: "image", url: "blob:x", thumbnailUrl: "blob:x", filename: "shot.png" })
    expect(isPendingGalleryId(item.attachmentId)).toBe(true)
  })

  it("builds a video item with an empty poster (no client-side thumbnail pre-send)", () => {
    const item = buildPendingGalleryItem("video", "blob:v", "clip.mp4", "blob:v")
    expect(item).toMatchObject({ type: "video", url: "blob:v", thumbnailUrl: "", filename: "clip.mp4" })
  })

  it("builds document items without a thumbnail field", () => {
    for (const type of ["pdf", "markdown", "html", "text"] as const) {
      const item = buildPendingGalleryItem(type, "blob:d", `f.${type}`, "blob:d")
      expect(item).toMatchObject({ type, url: "blob:d", filename: `f.${type}` })
      expect("thumbnailUrl" in item).toBe(false)
    }
  })
})
