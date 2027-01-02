import type { Pool } from "pg"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { getDocumentProxy, getResolvedPDFJS, renderPageAsImage } from "unpdf"
import type { PDFPageProxy } from "unpdf/pdfjs"
import { createWorker } from "tesseract.js"
import { withClient, withTransaction } from "../../../db"
import { pdfPageId, pdfJobId, extractionId } from "../../../lib/id"
import { AttachmentRepository } from "../repository"
import { AttachmentExtractionRepository } from "../extraction-repository"
import { PdfPageExtractionRepository } from "./page-extraction-repository"
import { PdfProcessingJobRepository } from "./job-repository"
import type { StorageProvider } from "../../../lib/storage/s3-client"
import type { AI } from "@threahq/agent-runtime"
import type { ThreaQueueManager } from "../../../lib/queue"
import { ProcessingStatuses, PdfJobStatuses, PdfPageClassifications, PdfSizeTiers } from "@threahq/types"
import type { PdfPageClassification, PdfSizeTier } from "@threahq/types"
import { JobQueues } from "../../../lib/queue"
import { OutboxRepository } from "../../../lib/outbox"
import { logger } from "../../../lib/logger"
import { classifyPage, type TextItemWithPosition } from "./classifier"
import {
  PDF_SIZE_THRESHOLDS,
  PDF_LAYOUT_MODEL_ID,
  PDF_SUMMARY_MODEL_ID,
  PDF_TEMPERATURES,
  PDF_LAYOUT_SYSTEM_PROMPT,
  PDF_LAYOUT_USER_PROMPT,
  PDF_SUMMARY_SYSTEM_PROMPT,
  PDF_SUMMARY_USER_PROMPT,
  layoutExtractionSchema,
  documentSummarySchema,
} from "./config"
import type { PdfProcessingServiceDeps, PdfProcessingServiceLike } from "./types"

let imageOps: ReadonlySet<number> | null = null

async function getImageOps(): Promise<ReadonlySet<number>> {
  if (imageOps) return imageOps
  const { OPS } = await getResolvedPDFJS()
  imageOps = new Set([
    OPS.paintImageXObject,
    OPS.paintImageXObjectRepeat,
    OPS.paintInlineImageXObject,
    OPS.paintInlineImageXObjectGroup,
    OPS.paintImageMaskXObject,
    OPS.paintImageMaskXObjectGroup,
    OPS.paintImageMaskXObjectRepeat,
  ])
  return imageOps
}

export async function readPdfPage(
  page: PDFPageProxy
): Promise<{ classification: PdfPageClassification; rawText: string | null; imageCount: number }> {
  const textContent = await page.getTextContent()
  const textItems: TextItemWithPosition[] = []
  const textStrings: string[] = []

  for (const item of textContent.items) {
    if ("str" in item && "transform" in item) {
      const textItem = item as { str: string; transform: number[]; width: number; height: number }
      if (textItem.str.length > 0) {
        textStrings.push(textItem.str)
        textItems.push({
          str: textItem.str,
          x: textItem.transform[4],
          y: textItem.transform[5],
          width: textItem.width ?? 0,
          height: textItem.height ?? 0,
        })
      }
    }
  }

  const rawText = textStrings.join(" ")

  const operators = await page.getOperatorList()
  const imageOpSet = await getImageOps()
  const imageCount = operators.fnArray.filter((fn: number) => imageOpSet.has(fn)).length

  const { classification } = classifyPage({ rawText, imageCount, textItems })

  return { classification, rawText: rawText.length > 0 ? rawText : null, imageCount }
}

const PDF_RENDER_MAX_PIXELS = 128 * 1024 * 1024

export async function renderPdfPageToPng(pdfData: Uint8Array, pageNumber: number): Promise<Buffer> {
  const png = await renderPageAsImage(pdfData, pageNumber, {
    canvasImport: () => import("@napi-rs/canvas"),
    scale: 2.0,
    maxCanvasPixels: PDF_RENDER_MAX_PIXELS,
  })
  return Buffer.from(png)
}

export class PdfProcessingService implements PdfProcessingServiceLike {
  private readonly pool: Pool
  private readonly ai: AI
  private readonly storage: StorageProvider
  private readonly jobQueue: ThreaQueueManager

  constructor(deps: PdfProcessingServiceDeps) {
    this.pool = deps.pool
    this.ai = deps.ai
    this.storage = deps.storage
    this.jobQueue = deps.jobQueue
  }

  async prepare(workspaceId: string, attachmentId: string): Promise<void> {
    const log = logger.child({ attachmentId, phase: "prepare" })

    const attachment = await withClient(this.pool, async (client) => {
      const att = await AttachmentRepository.findById(client, workspaceId, attachmentId)
      if (!att) {
        log.warn("Attachment not found, skipping")
        return null
      }

      const claimed = await AttachmentRepository.updateProcessingStatus(
        client,
        workspaceId,
        attachmentId,
        ProcessingStatuses.PROCESSING,
        { onlyIfStatusIn: [ProcessingStatuses.PENDING, ProcessingStatuses.PROCESSING, ProcessingStatuses.FAILED] }
      )

      if (!claimed) {
        log.info({ currentStatus: att.processingStatus }, "Attachment already completed/skipped")
        return null
      }

      return att
    })

    if (!attachment) {
      return
    }

    log.info({ filename: attachment.filename }, "Starting PDF preparation")

    let pdfData: Uint8Array
    let pageInfos: Array<{
      pageNumber: number
      classification: PdfPageClassification
      rawText: string | null
      imageCount: number
    }>

    try {
      const pdfBuffer = await this.storage.getObject(attachment.storagePath)
      pdfData = new Uint8Array(pdfBuffer)

      const pdf = await getDocumentProxy(pdfData)
      const totalPages = pdf.numPages

      log.info({ totalPages }, "PDF loaded, extracting pages")

      pageInfos = []
      for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
        const page = await pdf.getPage(pageNum)
        pageInfos.push({ pageNumber: pageNum, ...(await readPdfPage(page)) })
      }

      log.info({ pageCount: pageInfos.length }, "Pages extracted and classified")
    } catch (error) {
      log.error({ error }, "PDF extraction failed")
      throw error
    }

    const totalPages = pageInfos.length
    const jobId = pdfJobId()
    const sizeTier = this.determineSizeTier(totalPages)

    await withTransaction(this.pool, async (client) => {
      await PdfProcessingJobRepository.insert(client, {
        id: jobId,
        attachmentId,
        workspaceId: attachment.workspaceId,
        totalPages,
        status: PdfJobStatuses.PREPARING,
      })

      const pageRecords = pageInfos.map((info) => ({
        id: pdfPageId(),
        attachmentId,
        workspaceId: attachment.workspaceId,
        pageNumber: info.pageNumber,
        classification: info.classification,
        rawText: info.rawText,
        processingStatus: ProcessingStatuses.PENDING,
      }))

      for (const record of pageRecords) {
        await PdfPageExtractionRepository.insert(client, record)
      }

      await PdfProcessingJobRepository.updateStatus(client, workspaceId, jobId, PdfJobStatuses.PROCESSING_PAGES)
    })

    const pagesNeedingProcessing = pageInfos.filter(
      (p) => p.classification !== PdfPageClassifications.TEXT_RICH && p.classification !== PdfPageClassifications.EMPTY
    )
    const pagesAlreadyComplete = totalPages - pagesNeedingProcessing.length

    if (pagesAlreadyComplete > 0) {
      await withTransaction(this.pool, async (client) => {
        for (let i = 0; i < pagesAlreadyComplete; i++) {
          await PdfProcessingJobRepository.incrementPagesCompleted(client, workspaceId, jobId)
        }
      })
    }

    for (const page of pagesNeedingProcessing) {
      await this.jobQueue.send(JobQueues.PDF_PROCESS_PAGE, {
        attachmentId,
        workspaceId: attachment.workspaceId,
        pageNumber: page.pageNumber,
        pdfJobId: jobId,
      })
    }

    if (pagesNeedingProcessing.length === 0) {
      await this.jobQueue.send(JobQueues.PDF_ASSEMBLE, {
        attachmentId,
        workspaceId: attachment.workspaceId,
        pdfJobId: jobId,
      })
    }

    log.info(
      { totalPages, sizeTier, pagesNeedingProcessing: pagesNeedingProcessing.length },
      "PDF preparation complete, jobs fanned out"
    )
  }

  async processPage(workspaceId: string, attachmentId: string, pageNumber: number, pdfJobId: string): Promise<void> {
    const log = logger.child({ attachmentId, pageNumber, pdfJobId, phase: "processPage" })

    const { page, attachment } = await withClient(this.pool, async (client) => {
      const att = await AttachmentRepository.findById(client, workspaceId, attachmentId)
      if (!att) {
        log.warn("Attachment not found")
        return { page: null, attachment: null }
      }

      const pageRecord = await PdfPageExtractionRepository.findByAttachmentAndPage(
        client,
        workspaceId,
        attachmentId,
        pageNumber
      )
      if (!pageRecord) {
        log.warn("Page record not found")
        return { page: null, attachment: null }
      }

      const claimed = await PdfPageExtractionRepository.updateProcessingStatus(
        client,
        workspaceId,
        pageRecord.id,
        ProcessingStatuses.PROCESSING,
        { onlyIfStatusIn: [ProcessingStatuses.PENDING, ProcessingStatuses.PROCESSING, ProcessingStatuses.FAILED] }
      )

      if (!claimed) {
        log.info({ currentStatus: pageRecord.processingStatus }, "Page already processed")
        return { page: null, attachment: att }
      }

      return { page: pageRecord, attachment: att }
    })

    if (!page || !attachment) {
      await this.checkAndTriggerAssemble(workspaceId, attachmentId, pdfJobId)
      return
    }

    log.info({ classification: page.classification }, "Processing page")

    let processedContent: {
      ocrText?: string | null
      markdownContent?: string | null
    } = {}

    try {
      switch (page.classification) {
        case PdfPageClassifications.TEXT_RICH:
        case PdfPageClassifications.EMPTY:
          break

        case PdfPageClassifications.SCANNED:
          processedContent = await this.processScannedPage(attachment.storagePath, pageNumber)
          break

        case PdfPageClassifications.COMPLEX_LAYOUT:
          processedContent = await this.processComplexPage(attachment, pageNumber)
          break

        case PdfPageClassifications.MIXED:
          processedContent = await this.processMixedPage(attachment, pageNumber)
          break
      }
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      log.error({ error }, "Page processing failed")

      await withTransaction(this.pool, async (client) => {
        await PdfPageExtractionRepository.updateProcessingStatus(
          client,
          workspaceId,
          page.id,
          ProcessingStatuses.FAILED,
          {
            errorMessage: error instanceof Error ? error.message : String(error),
          }
        )
        await PdfProcessingJobRepository.incrementPagesFailed(client, workspaceId, pdfJobId)
      })

      await this.checkAndTriggerAssemble(workspaceId, attachmentId, pdfJobId)
      return
    }

    await withTransaction(this.pool, async (client) => {
      await PdfPageExtractionRepository.update(client, workspaceId, page.id, {
        ocrText: processedContent.ocrText,
        markdownContent: processedContent.markdownContent,
        processingStatus: ProcessingStatuses.COMPLETED,
      })

      await PdfProcessingJobRepository.incrementPagesCompleted(client, workspaceId, pdfJobId)
    })

    log.info("Page processing complete")

    await this.checkAndTriggerAssemble(workspaceId, attachmentId, pdfJobId)
  }

  async assemble(workspaceId: string, attachmentId: string, pdfJobId: string): Promise<void> {
    const log = logger.child({ attachmentId, pdfJobId, phase: "assemble" })

    const { attachment, pages, job } = await withClient(this.pool, async (client) => {
      const att = await AttachmentRepository.findById(client, workspaceId, attachmentId)
      const pdfJob = await PdfProcessingJobRepository.findById(client, workspaceId, pdfJobId)
      const pageExtractions = await PdfPageExtractionRepository.findByAttachmentId(client, workspaceId, attachmentId)

      if (pdfJob) {
        await PdfProcessingJobRepository.updateStatus(client, workspaceId, pdfJobId, PdfJobStatuses.ASSEMBLING, {
          onlyIfStatus: PdfJobStatuses.PROCESSING_PAGES,
        })
      }

      return { attachment: att, pages: pageExtractions, job: pdfJob }
    })

    if (!attachment || !job) {
      log.warn("Attachment or job not found")
      return
    }

    log.info({ pageCount: pages.length }, "Assembling document")

    let summary: {
      title: string | null
      summary: string
      sections: Array<{ startPage: number; endPage: number; title: string }>
    }
    let fullText: string

    try {
      fullText = pages
        .map((p) => {
          const content = p.markdownContent ?? p.ocrText ?? p.rawText ?? ""
          return content.trim()
        })
        .filter((c) => c.length > 0)
        .join("\n\n---\n\n")

      const sizeTier = this.determineSizeTier(pages.length)

      if (sizeTier === PdfSizeTiers.SMALL) {
        summary = {
          title: this.extractTitleFromContent(fullText),
          summary: this.createSimpleSummary(fullText),
          sections: [],
        }
      } else {
        const summaryPrompt = PDF_SUMMARY_USER_PROMPT.replace("{totalPages}", String(pages.length)).replace(
          "{content}",
          fullText.slice(0, 50000)
        )

        const { value } = await this.ai.generateObject({
          model: PDF_SUMMARY_MODEL_ID,
          schema: documentSummarySchema,
          temperature: PDF_TEMPERATURES.summary,
          messages: [
            { role: "system", content: PDF_SUMMARY_SYSTEM_PROMPT },
            { role: "user", content: summaryPrompt },
          ],
          telemetry: {
            functionId: "pdf-summary",
            metadata: {
              attachment_id: attachmentId,
              workspace_id: attachment.workspaceId,
              page_count: pages.length,
              size_tier: sizeTier,
            },
          },
          context: { workspaceId: attachment.workspaceId },
        })

        summary = {
          title: value.title,
          summary: value.summary,
          sections: value.sections,
        }
      }

      log.info({ titleFound: !!summary.title, sectionCount: summary.sections.length }, "Summary generated")
    } catch (error) {
      log.error({ error }, "Summary generation failed")
      throw error
    }

    const sizeTier = this.determineSizeTier(pages.length)

    await withTransaction(this.pool, async (client) => {
      await AttachmentExtractionRepository.insert(client, {
        id: extractionId(),
        attachmentId,
        workspaceId: attachment.workspaceId,
        contentType: "document",
        summary: summary.summary,
        fullText: sizeTier === PdfSizeTiers.LARGE ? null : fullText,
        structuredData: null,
        sourceType: "pdf",
        pdfMetadata: {
          totalPages: pages.length,
          sizeTier,
          sections: summary.sections,
        },
      })

      await PdfProcessingJobRepository.updateStatus(client, workspaceId, pdfJobId, PdfJobStatuses.COMPLETED)

      await AttachmentRepository.updateProcessingStatus(client, workspaceId, attachmentId, ProcessingStatuses.COMPLETED)

      await OutboxRepository.insert(client, "attachment:extraction_completed", {
        workspaceId: attachment.workspaceId,
        attachmentId,
        contentType: "document",
      })
    })

    log.info({ sizeTier, totalPages: pages.length }, "PDF processing complete")
  }

  private determineSizeTier(pageCount: number): PdfSizeTier {
    if (pageCount < PDF_SIZE_THRESHOLDS.small) {
      return PdfSizeTiers.SMALL
    }
    if (pageCount <= PDF_SIZE_THRESHOLDS.medium) {
      return PdfSizeTiers.MEDIUM
    }
    return PdfSizeTiers.LARGE
  }

  private async processScannedPage(storagePath: string, pageNumber: number): Promise<{ ocrText: string | null }> {
    const log = logger.child({ storagePath, pageNumber, method: "processScannedPage" })

    const pdfBuffer = await this.storage.getObject(storagePath)
    const image = await renderPdfPageToPng(new Uint8Array(pdfBuffer), pageNumber)

    const worker = await createWorker("eng")
    try {
      const { data } = await worker.recognize(image)
      log.info({ textLength: data.text.length }, "OCR complete")
      return { ocrText: data.text || null }
    } catch (error) {
      log.error({ error }, "OCR failed")
      return { ocrText: null }
    } finally {
      await worker.terminate()
    }
  }

  private async processComplexPage(
    attachment: { storagePath: string; workspaceId: string; id: string },
    pageNumber: number
  ): Promise<{ markdownContent: string | null }> {
    const log = logger.child({ attachmentId: attachment.id, pageNumber, method: "processComplexPage" })

    const pdfBuffer = await this.storage.getObject(attachment.storagePath)
    const base64 = (await renderPdfPageToPng(new Uint8Array(pdfBuffer), pageNumber)).toString("base64")

    try {
      const { value } = await this.ai.generateObject({
        model: PDF_LAYOUT_MODEL_ID,
        schema: layoutExtractionSchema,
        temperature: PDF_TEMPERATURES.layout,
        messages: [
          { role: "system", content: PDF_LAYOUT_SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: PDF_LAYOUT_USER_PROMPT },
              { type: "file", data: base64, mediaType: "image/png" },
            ],
          },
        ],
        telemetry: {
          functionId: "pdf-layout-extraction",
          metadata: {
            attachment_id: attachment.id,
            workspace_id: attachment.workspaceId,
            page_number: pageNumber,
          },
        },
        context: { workspaceId: attachment.workspaceId },
      })

      log.info({ markdownLength: value.markdown.length }, "Layout extraction complete")
      return { markdownContent: value.markdown }
    } catch (error) {
      if (error instanceof AISpendDeniedError) throw error
      log.error({ error }, "Layout extraction failed")
      return { markdownContent: null }
    }
  }

  private async processMixedPage(
    attachment: { storagePath: string; workspaceId: string; id: string },
    pageNumber: number
  ): Promise<{ markdownContent: string | null }> {
    try {
      return await this.processComplexPage(attachment, pageNumber)
    } catch (error) {
      if (!(error instanceof AISpendDeniedError)) throw error
      logger.warn(
        { attachmentId: attachment.id, pageNumber },
        "Layout extraction spend-denied, keeping native text for mixed page"
      )
      return { markdownContent: null }
    }
  }

  private async checkAndTriggerAssemble(workspaceId: string, attachmentId: string, pdfJobId: string): Promise<void> {
    const allDone = await PdfProcessingJobRepository.isAllPagesProcessed(this.pool, workspaceId, pdfJobId)

    if (allDone) {
      await this.jobQueue.send(JobQueues.PDF_ASSEMBLE, {
        attachmentId,
        workspaceId,
        pdfJobId,
      })
    }
  }

  private extractTitleFromContent(content: string): string | null {
    const firstLine = content.split("\n")[0]?.trim()
    if (firstLine && firstLine.length < 100 && firstLine.length > 5) {
      return firstLine.replace(/^#\s*/, "")
    }
    return null
  }

  private createSimpleSummary(content: string): string {
    const words = content.split(/\s+/).slice(0, 50)
    return words.join(" ") + (words.length === 50 ? "..." : "")
  }
}
