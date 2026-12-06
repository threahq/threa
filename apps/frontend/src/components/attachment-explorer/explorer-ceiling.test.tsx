import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@/test"
import * as attachmentsApiModule from "@/api/attachments"
import type { AttachmentSearchItem } from "@/api/attachments"
import * as preferencesModule from "@/contexts/preferences-context"
import { MARKDOWN_RENDER_MAX_BYTES } from "@/lib/attachment-kind"
import { ExplorerPreview } from "./explorer-preview"
import { ExplorerRow } from "./explorer-row"

const MIB = 1024 * 1024

function makeItem(overrides: Partial<AttachmentSearchItem>): AttachmentSearchItem {
  return {
    id: "attach_big",
    workspaceId: "ws_1",
    streamId: "str_design",
    messageId: "msg_1",
    uploadedBy: "usr_1",
    filename: "panorama.png",
    mimeType: "image/png",
    sizeBytes: MIB,
    storageProvider: "s3",
    storagePath: "ws_1/attach_big/panorama.png",
    processingStatus: "completed",
    safetyStatus: "clean",
    createdAt: new Date("2026-05-01T10:00:00.000Z").toISOString() as unknown as Date,
    extraction: null,
    streamSlug: "design",
    streamName: "Design",
    streamType: "channel",
    uploaderSlug: "mira",
    uploaderName: "Mira",
    referenceCount: 0,
    docBlockId: null,
    ...overrides,
  } as AttachmentSearchItem
}

function renderBoth(item: AttachmentSearchItem) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ExplorerRow workspaceId="ws_1" item={item} isSelected onSelect={() => undefined} />
        <ExplorerPreview workspaceId="ws_1" item={item} />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("explorer over the processing cap", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(preferencesModule, "usePreferences").mockReturnValue({
      preferences: { dateFormat: "YYYY-MM-DD", timeFormat: "24h", timezone: "UTC" } as never,
    } as unknown as ReturnType<typeof preferencesModule.usePreferences>)
  })

  it.each([
    ["a picture", MIB, true],
    ["a file with Open original", 150 * MIB, false],
  ] as const)("should show an image as %s when it is %i bytes", async (_case, sizeBytes, renderable) => {
    const getDownloadUrl = vi
      .spyOn(attachmentsApiModule.attachmentsApi, "getDownloadUrl")
      .mockImplementation(async (_ws, _id, opts) => `https://example.test/${opts?.variant ?? "raw"}`)
    renderBoth(makeItem({ sizeBytes }))

    await waitFor(() => expect(getDownloadUrl).toHaveBeenCalledWith("ws_1", "attach_big", { variant: "raw" }))
    if (!renderable) await screen.findByText("Open original")
    expect({
      thumbnailRequested: getDownloadUrl.mock.calls.some(([, , opts]) => opts?.variant === "thumbnail"),
      pictures: document.querySelectorAll("img").length > 0,
      openOriginal: !!screen.queryByText("Open original"),
    }).toEqual({ thumbnailRequested: renderable, pictures: renderable, openOriginal: !renderable })
  })

  it.each([
    ["in the viewer", MARKDOWN_RENDER_MAX_BYTES, true],
    ["as a file with Open original", MARKDOWN_RENDER_MAX_BYTES + 1, false],
  ] as const)("should show a markdown file %s when it is %i bytes", async (_case, sizeBytes, previewed) => {
    vi.spyOn(attachmentsApiModule.attachmentsApi, "getDownloadUrl").mockResolvedValue("https://example.test/notes.md")
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("# Notes"))
    renderBoth(makeItem({ id: "attach_doc", filename: "notes.md", mimeType: "text/markdown", sizeBytes }))

    if (previewed) await waitFor(() => expect(fetchSpy).toHaveBeenCalled())
    else await screen.findByText("Open original")
    expect({
      fetchedWhole: fetchSpy.mock.calls.length > 0,
      openOriginal: !!screen.queryByText("Open original"),
    }).toEqual({ fetchedWhole: previewed, openOriginal: !previewed })
  })
})
