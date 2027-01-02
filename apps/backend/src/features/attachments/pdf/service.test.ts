import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { PdfPageClassifications, ProcessingStatuses } from "@threahq/types"
import * as dbModule from "../../../db"
import { AttachmentRepository } from "../repository"
import { PdfPageExtractionRepository } from "./page-extraction-repository"
import { PdfProcessingJobRepository } from "./job-repository"
import sharp from "sharp"
import { getDocumentProxy } from "unpdf"
import { PdfProcessingService, readPdfPage, renderPdfPageToPng } from "./service"

describe("PdfProcessingService.processPage", () => {
  afterEach(() => mock.restore())

  it("should leave the page claimable and propagate a spend denial instead of failing the page", async () => {
    const fakeClient = {} as PoolClient
    spyOn(dbModule, "withClient").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withClient)
    spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withTransaction)
    const findAttachment = spyOn(AttachmentRepository, "findById").mockResolvedValue({
      id: "attach_1",
      workspaceId: "ws_1",
      storagePath: "ws_1/attach_1.pdf",
    } as never)
    const findPage = spyOn(PdfPageExtractionRepository, "findByAttachmentAndPage").mockResolvedValue({
      id: "pdfpage_1",
      classification: PdfPageClassifications.COMPLEX_LAYOUT,
      processingStatus: ProcessingStatuses.PENDING,
    } as never)
    const updateStatus = spyOn(PdfPageExtractionRepository, "updateProcessingStatus").mockResolvedValue(true as never)
    const incrementFailed = spyOn(PdfProcessingJobRepository, "incrementPagesFailed").mockResolvedValue(
      undefined as never
    )
    const isAllDone = spyOn(PdfProcessingJobRepository, "isAllPagesProcessed").mockResolvedValue(false)

    const denial = new AISpendDeniedError(
      { workspaceId: "ws_1", functionId: "pdf-layout-extraction" },
      "workspace_limit"
    )
    const service = new PdfProcessingService({
      pool: {} as never,
      ai: {} as never,
      storage: {} as never,
      jobQueue: {} as never,
    })
    spyOn(service as never, "processComplexPage").mockRejectedValue(denial as never)

    await expect(service.processPage("ws_1", "attach_1", 1, "pdfjob_1")).rejects.toBe(denial)

    expect({
      attachmentLookup: findAttachment.mock.calls.map((call) => call.slice(1)),
      pageLookup: findPage.mock.calls.map((call) => call.slice(1)),
      statusClaims: updateStatus.mock.calls.map((call) => call.slice(1, 4)),
      pagesFailed: incrementFailed.mock.calls.length,
      assembleChecks: isAllDone.mock.calls.length,
    }).toEqual({
      attachmentLookup: [["ws_1", "attach_1"]],
      pageLookup: [["ws_1", "attach_1", 1]],
      statusClaims: [["ws_1", "pdfpage_1", ProcessingStatuses.PROCESSING]],
      pagesFailed: 0,
      assembleChecks: 0,
    })
  })

  it("should complete a mixed page on its native text when layout extraction is spend-denied", async () => {
    const fakeClient = {} as PoolClient
    spyOn(dbModule, "withClient").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withClient)
    spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withTransaction)
    spyOn(AttachmentRepository, "findById").mockResolvedValue({
      id: "attach_1",
      workspaceId: "ws_1",
      storagePath: "ws_1/attach_1.pdf",
    } as never)
    spyOn(PdfPageExtractionRepository, "findByAttachmentAndPage").mockResolvedValue({
      id: "pdfpage_1",
      classification: PdfPageClassifications.MIXED,
      processingStatus: ProcessingStatuses.PENDING,
    } as never)
    spyOn(PdfPageExtractionRepository, "updateProcessingStatus").mockResolvedValue(true as never)
    const updatePage = spyOn(PdfPageExtractionRepository, "update").mockResolvedValue(undefined as never)
    const incrementCompleted = spyOn(PdfProcessingJobRepository, "incrementPagesCompleted").mockResolvedValue(
      undefined as never
    )
    const incrementFailed = spyOn(PdfProcessingJobRepository, "incrementPagesFailed").mockResolvedValue(
      undefined as never
    )
    spyOn(PdfProcessingJobRepository, "isAllPagesProcessed").mockResolvedValue(false)

    const service = new PdfProcessingService({
      pool: {} as never,
      ai: {} as never,
      storage: {} as never,
      jobQueue: {} as never,
    })
    spyOn(service as never, "processComplexPage").mockRejectedValue(
      new AISpendDeniedError({ workspaceId: "ws_1", functionId: "pdf-layout-extraction" }, "workspace_limit") as never
    )

    await service.processPage("ws_1", "attach_1", 1, "pdfjob_1")

    expect({
      pageUpdates: updatePage.mock.calls.map((call) => call.slice(1)),
      pagesCompleted: incrementCompleted.mock.calls.length,
      pagesFailed: incrementFailed.mock.calls.length,
    }).toEqual({
      pageUpdates: [
        [
          "ws_1",
          "pdfpage_1",
          { ocrText: undefined, markdownContent: null, processingStatus: ProcessingStatuses.COMPLETED },
        ],
      ],
      pagesCompleted: 1,
      pagesFailed: 0,
    })
  })

  it("should fail the page and count it against the job in the job's workspace when page processing rejects", async () => {
    const fakeClient = {} as PoolClient
    spyOn(dbModule, "withClient").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withClient)
    spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withTransaction)
    spyOn(AttachmentRepository, "findById").mockResolvedValue({
      id: "attach_1",
      workspaceId: "ws_1",
      storagePath: "ws_1/attach_1.pdf",
    } as never)
    spyOn(PdfPageExtractionRepository, "findByAttachmentAndPage").mockResolvedValue({
      id: "pdfpage_1",
      classification: PdfPageClassifications.COMPLEX_LAYOUT,
      processingStatus: ProcessingStatuses.PENDING,
    } as never)
    const updateStatus = spyOn(PdfPageExtractionRepository, "updateProcessingStatus").mockResolvedValue(true as never)
    const incrementFailed = spyOn(PdfProcessingJobRepository, "incrementPagesFailed").mockResolvedValue(
      undefined as never
    )
    const isAllDone = spyOn(PdfProcessingJobRepository, "isAllPagesProcessed").mockResolvedValue(false)
    const service = new PdfProcessingService({
      pool: {} as never,
      ai: {} as never,
      storage: {} as never,
      jobQueue: {} as never,
    })
    spyOn(service as never, "processComplexPage").mockRejectedValue(new Error("vision failed") as never)

    await service.processPage("ws_1", "attach_1", 1, "pdfjob_1")

    expect({
      statusWrites: updateStatus.mock.calls.map((call) => call.slice(1)),
      pagesFailed: incrementFailed.mock.calls.map((call) => call.slice(1)),
      assembleChecks: isAllDone.mock.calls.map((call) => call.slice(1)),
    }).toEqual({
      statusWrites: [
        [
          "ws_1",
          "pdfpage_1",
          ProcessingStatuses.PROCESSING,
          {
            onlyIfStatusIn: [ProcessingStatuses.PENDING, ProcessingStatuses.PROCESSING, ProcessingStatuses.FAILED],
          },
        ],
        ["ws_1", "pdfpage_1", ProcessingStatuses.FAILED, { errorMessage: "vision failed" }],
      ],
      pagesFailed: [["ws_1", "pdfjob_1"]],
      assembleChecks: [["ws_1", "pdfjob_1"]],
    })
  })

  it("should fail a page when the storage read throws instead of completing it with no text", async () => {
    const fakeClient = {} as PoolClient
    spyOn(dbModule, "withClient").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withClient)
    spyOn(dbModule, "withTransaction").mockImplementation((async (_pool: unknown, fn: (c: PoolClient) => unknown) =>
      fn(fakeClient)) as typeof dbModule.withTransaction)
    spyOn(AttachmentRepository, "findById").mockResolvedValue({
      id: "attach_1",
      workspaceId: "ws_1",
      storagePath: "ws_1/attach_1.pdf",
    } as never)
    spyOn(PdfPageExtractionRepository, "findByAttachmentAndPage").mockResolvedValue({
      id: "pdfpage_1",
      classification: PdfPageClassifications.COMPLEX_LAYOUT,
      processingStatus: ProcessingStatuses.PENDING,
    } as never)
    const updateStatus = spyOn(PdfPageExtractionRepository, "updateProcessingStatus").mockResolvedValue(true as never)
    spyOn(PdfPageExtractionRepository, "update").mockResolvedValue(undefined as never)
    const incrementFailed = spyOn(PdfProcessingJobRepository, "incrementPagesFailed").mockResolvedValue(
      undefined as never
    )
    const incrementCompleted = spyOn(PdfProcessingJobRepository, "incrementPagesCompleted").mockResolvedValue(
      undefined as never
    )
    spyOn(PdfProcessingJobRepository, "isAllPagesProcessed").mockResolvedValue(true)

    const service = new PdfProcessingService({
      pool: {} as never,
      ai: {} as never,
      storage: { getObject: mock(async () => Promise.reject(new Error("renderer unavailable"))) } as never,
      jobQueue: { send: mock(async () => "job_1") } as never,
    })

    await service.processPage("ws_1", "attach_1", 1, "pdfjob_1")

    expect({
      statusWrites: updateStatus.mock.calls.map((call) => call.slice(1)),
      pagesFailed: incrementFailed.mock.calls.map((call) => call.slice(1)),
      pagesCompleted: incrementCompleted.mock.calls.length,
    }).toEqual({
      statusWrites: [
        [
          "ws_1",
          "pdfpage_1",
          ProcessingStatuses.PROCESSING,
          {
            onlyIfStatusIn: [ProcessingStatuses.PENDING, ProcessingStatuses.PROCESSING, ProcessingStatuses.FAILED],
          },
        ],
        ["ws_1", "pdfpage_1", ProcessingStatuses.FAILED, { errorMessage: "renderer unavailable" }],
      ],
      pagesFailed: [["ws_1", "pdfjob_1"]],
      pagesCompleted: 0,
    })
  })
})

describe("renderPdfPageToPng", () => {
  it("rasterizes an image-bearing page, the scanned-page shape, without OffscreenCanvas", async () => {
    expect((globalThis as Record<string, unknown>).OffscreenCanvas).toBeUndefined()

    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .jpeg()
      .toBuffer()
    const png = await renderPdfPageToPng(new Uint8Array(buildImagePagePdf(jpeg)), 1)

    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true })
    expect({ width: info.width, height: info.height }).toEqual({ width: 400, height: 400 })

    const centerOffset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels
    const [red, green, blue] = data.subarray(centerOffset, centerOffset + 3)
    expect({ red: red < 60, green: green < 60, blue: blue > 200 }).toEqual({ red: true, green: true, blue: true })
  })

  it("should rasterize a poster-sized page", async () => {
    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .jpeg()
      .toBuffer()
    const poster = { width: 36 * 72, height: 48 * 72 }

    const png = await renderPdfPageToPng(new Uint8Array(buildImagePagePdf(jpeg, poster)), 1)

    const { width, height } = await sharp(png).metadata()
    expect({ width, height }).toEqual({ width: poster.width * 2, height: poster.height * 2 })
  })
})

describe("readPdfPage", () => {
  it("should classify a page as scanned when it holds only a raster image", async () => {
    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .jpeg()
      .toBuffer()
    const pdf = await getDocumentProxy(new Uint8Array(buildImagePagePdf(jpeg)))

    const page = await readPdfPage(await pdf.getPage(1))

    expect(page).toEqual({ classification: PdfPageClassifications.SCANNED, rawText: null, imageCount: 1 })
  })
})

function buildImagePagePdf(jpeg: Buffer, page = { width: 200, height: 200 }): Buffer {
  const content = "q 200 0 0 200 0 0 cm /Im1 Do Q\n"
  const header = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`,
  ]
  const imageDict = Buffer.from(
    `<< /Type /XObject /Subtype /Image /Width 16 /Height 16 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    "latin1"
  )
  const contentDict = Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}endstream`, "latin1")

  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")]
  const offsets: number[] = []
  let length = parts[0].length
  const push = (body: Buffer) => {
    offsets.push(length)
    parts.push(body)
    length += body.length
  }

  header.forEach((body, index) => push(Buffer.from(`${index + 1} 0 obj\n${body}\nendobj\n`, "latin1")))
  push(
    Buffer.concat([Buffer.from("4 0 obj\n", "latin1"), imageDict, jpeg, Buffer.from("\nendstream\nendobj\n", "latin1")])
  )
  push(Buffer.concat([Buffer.from("5 0 obj\n", "latin1"), contentDict, Buffer.from("\nendobj\n", "latin1")]))

  const xrefOffset = length
  let xref = `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) xref += `${offset.toString().padStart(10, "0")} 00000 n \n`
  xref += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  parts.push(Buffer.from(xref, "latin1"))

  return Buffer.concat(parts)
}
