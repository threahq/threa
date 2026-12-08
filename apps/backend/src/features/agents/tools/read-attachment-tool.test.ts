import { describe, it, expect, spyOn } from "bun:test"
import { ATTACHMENT_PROCESSING_MAX_BYTES } from "@threahq/types"
import { AttachmentExtractionRepository, PdfPageExtractionRepository } from "../../attachments"
import type { AttachmentService } from "../../attachments"
import { createReadAttachmentTool } from "./read-attachment-tool"
import type { WorkspaceToolDeps } from "./tool-deps"

const toolOpts = { toolCallId: "test" }

function makeAttachmentService(
  getAccessible: AttachmentService["getAccessible"] = async () => null,
  viaStreamIds?: string[]
): AttachmentService {
  return {
    getAccessibleVia: async (...args: Parameters<AttachmentService["getAccessible"]>) => {
      const attachment = await getAccessible(...args)
      if (!attachment) return null
      return { attachment, viaStreamIds: viaStreamIds ?? (attachment.streamId ? [attachment.streamId] : []) }
    },
  } as unknown as AttachmentService
}

function makeDeps(overrides?: Partial<WorkspaceToolDeps>): WorkspaceToolDeps {
  return {
    db: {} as WorkspaceToolDeps["db"],
    workspaceId: "workspace_test",
    accessibleStreamIds: ["stream_1", "stream_2"],
    invokingUserId: "usr_test",
    memoViewerUserId: undefined,
    memoAudience: { kind: "users", userIds: ["usr_test"] },
    peopleViewer: { kind: "user", userId: "usr_test" },
    searchService: {} as WorkspaceToolDeps["searchService"],
    storage: { getObject: async () => Buffer.from("test") } as unknown as WorkspaceToolDeps["storage"],
    attachmentService: makeAttachmentService(),
    memoExplorer: {} as WorkspaceToolDeps["memoExplorer"],
    ...overrides,
  }
}

const textAttachment = {
  id: "attach_1",
  filename: "snippet.txt",
  mimeType: "text/plain",
  sizeBytes: 2259,
  processingStatus: "completed",
  streamId: "stream_1",
  messageId: "msg_1",
  storagePath: "uploads/snippet.txt",
  createdAt: new Date("2026-02-03T10:00:00Z"),
}

const imageAttachment = {
  ...textAttachment,
  id: "attach_img",
  filename: "chart.png",
  mimeType: "image/png",
  storagePath: "uploads/chart.png",
}

describe("read_attachment — whole-file read", () => {
  it("returns extracted text and structured data for a document (no image bytes)", async () => {
    const deps = makeDeps({ attachmentService: makeAttachmentService(async () => textAttachment as any) })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue({
      contentType: "document",
      summary: "A Cargo.lock merge conflict snippet",
      fullText: "<<<<<<< conflict ... =======",
      structuredData: null,
      sourceType: "text",
      textMetadata: { totalLines: 36 },
    } as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: true })
    const result = await tool.config.execute({ attachmentId: "attach_1" }, toolOpts)
    const parsed = JSON.parse(result.output)

    expect(result.multimodal).toBeUndefined()
    expect(result.provenanceStreamIds).toEqual(["stream_1"])
    expect(parsed).toMatchObject({
      id: "attach_1",
      filename: "snippet.txt",
      mimeType: "text/plain",
      createdAt: "2026-02-03T10:00:00.000Z",
    })
    expect(parsed.extraction).toMatchObject({
      summary: "A Cargo.lock merge conflict snippet",
      fullText: "<<<<<<< conflict ... =======",
    })
    expect(extractionSpy).toHaveBeenCalledWith(deps.db, "workspace_test", "attach_1")

    extractionSpy.mockRestore()
  })

  it("attaches the image for a visual file on a vision-capable model", async () => {
    const imageData = Buffer.from("fake-png-data")
    const deps = makeDeps({
      attachmentService: makeAttachmentService(async () => imageAttachment as any),
      storage: { getObject: async () => imageData } as unknown as WorkspaceToolDeps["storage"],
    })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue(null as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: true })
    const result = await tool.config.execute({ attachmentId: "attach_img" }, toolOpts)

    expect(result.multimodal).toEqual([{ type: "image", url: `data:image/png;base64,${imageData.toString("base64")}` }])

    extractionSpy.mockRestore()
  })

  it("does not fetch image bytes when the model lacks vision", async () => {
    let fetched = false
    const deps = makeDeps({
      attachmentService: makeAttachmentService(async () => imageAttachment as any),
      storage: {
        getObject: async () => {
          fetched = true
          return Buffer.from("x")
        },
      } as unknown as WorkspaceToolDeps["storage"],
    })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue({
      contentType: "photo",
      summary: "a chart",
      fullText: null,
      structuredData: null,
    } as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: false })
    const result = await tool.config.execute({ attachmentId: "attach_img" }, toolOpts)

    expect(result.multimodal).toBeUndefined()
    expect(fetched).toBe(false)
    expect(JSON.parse(result.output).extraction.summary).toBe("a chart")

    extractionSpy.mockRestore()
  })

  it("should return an error without reading storage when an image exceeds the extraction ceiling", async () => {
    let fetched = false
    const deps = makeDeps({
      attachmentService: makeAttachmentService(
        async () => ({ ...imageAttachment, sizeBytes: ATTACHMENT_PROCESSING_MAX_BYTES + 1 }) as any
      ),
      storage: {
        getObject: async () => {
          fetched = true
          return Buffer.from("x")
        },
      } as unknown as WorkspaceToolDeps["storage"],
    })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue(null as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: true })
    const result = await tool.config.execute({ attachmentId: "attach_img" }, toolOpts)

    expect({ fetched, multimodal: result.multimodal, output: JSON.parse(result.output) }).toEqual({
      fetched: false,
      multimodal: undefined,
      output: { error: "This image is too large to view", attachmentId: "attach_img" },
    })

    extractionSpy.mockRestore()
  })

  it("returns an error when the attachment is not found or not accessible", async () => {
    const tool = createReadAttachmentTool(makeDeps(), { supportsVision: true })
    const { output } = await tool.config.execute({ attachmentId: "nonexistent" }, toolOpts)
    const parsed = JSON.parse(output)

    expect(parsed.error).toContain("not found or not accessible")
    expect(parsed.attachmentId).toBe("nonexistent")
  })

  it("should report the streams the access check granted the read through as its provenance", async () => {
    const referenced = { ...textAttachment, streamId: "stream_private" }
    const deps = makeDeps({
      attachmentService: makeAttachmentService(async () => referenced as any, ["stream_2"]),
    })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue(null as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: true })
    const result = await tool.config.execute({ attachmentId: "attach_1" }, toolOpts)

    expect({ provenanceStreamIds: result.provenanceStreamIds, id: JSON.parse(result.output).id }).toEqual({
      provenanceStreamIds: ["stream_2"],
      id: "attach_1",
    })

    extractionSpy.mockRestore()
  })
})

describe("read_attachment — section paging", () => {
  it("returns a line range for a large text file", async () => {
    const deps = makeDeps({
      attachmentService: makeAttachmentService(async () => textAttachment as any),
      storage: {
        getObject: async () => Buffer.from("line0\nline1\nline2\nline3"),
      } as unknown as WorkspaceToolDeps["storage"],
    })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue({
      sourceType: "text",
      textMetadata: { totalLines: 4 },
    } as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: false })
    const { output } = await tool.config.execute(
      { attachmentId: "attach_1", section: { kind: "lines", startLine: 1, endLine: 3 } },
      toolOpts
    )
    const parsed = JSON.parse(output)

    expect({
      content: parsed.content,
      lineRange: parsed.lineRange,
      extractionLookups: extractionSpy.mock.calls,
    }).toEqual({
      content: "line1\nline2",
      lineRange: "1-2 of 4",
      extractionLookups: [[deps.db, "workspace_test", "attach_1"]],
    })

    extractionSpy.mockRestore()
  })

  it("returns a page range for a PDF through the workspace-scoped page lookup", async () => {
    const deps = makeDeps({ attachmentService: makeAttachmentService(async () => textAttachment as any) })
    const extractionSpy = spyOn(AttachmentExtractionRepository, "findByAttachmentId").mockResolvedValue({
      sourceType: "pdf",
      pdfMetadata: { totalPages: 3 },
    } as any)
    const pagesSpy = spyOn(PdfPageExtractionRepository, "findByAttachmentAndPageRange").mockResolvedValue([
      { markdownContent: "page one", ocrText: null, rawText: null },
      { markdownContent: null, ocrText: null, rawText: "page two" },
    ] as any)

    const tool = createReadAttachmentTool(deps, { supportsVision: false })
    const { output } = await tool.config.execute(
      { attachmentId: "attach_1", section: { kind: "pages", startPage: 1, endPage: 2 } },
      toolOpts
    )
    const parsed = JSON.parse(output)

    expect({
      content: parsed.content,
      pageRange: parsed.pageRange,
      extractionLookups: extractionSpy.mock.calls,
      pageLookups: pagesSpy.mock.calls,
    }).toEqual({
      content: "page one\n\n---\n\npage two",
      pageRange: "1-2 of 3",
      extractionLookups: [[deps.db, "workspace_test", "attach_1"]],
      pageLookups: [[deps.db, "workspace_test", "attach_1", 1, 2]],
    })

    extractionSpy.mockRestore()
    pagesSpy.mockRestore()
  })
})
