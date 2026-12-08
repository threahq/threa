/**
 * PDF Repository Integration Tests
 *
 * Tests verify:
 * 1. PdfPageExtractionRepository CRUD operations
 * 2. PdfProcessingJobRepository CRUD and atomic operations
 * 3. Coordination between repositories
 */

import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { setupTestDatabase, withTestTransaction, addTestMember } from "./setup"
import { WorkspaceRepository } from "../../src/features/workspaces"
import { StreamRepository } from "../../src/features/streams"
import {
  AttachmentRepository,
  PdfPageExtractionRepository,
  PdfProcessingJobRepository,
} from "../../src/features/attachments"
import { userId, workspaceId, streamId, attachmentId, pdfPageId, pdfJobId } from "../../src/lib/id"
import { ProcessingStatuses, PdfJobStatuses, PdfPageClassifications } from "@threahq/types"

describe("PDF Repositories", () => {
  let pool: Pool
  let testUserId: string
  let testWorkspaceId: string
  let testStreamId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()

    testUserId = userId()
    testWorkspaceId = workspaceId()
    testStreamId = streamId()

    await withTestTransaction(pool, async (client) => {
      await WorkspaceRepository.insert(client, {
        id: testWorkspaceId,
        name: "PDF Test Workspace",
        slug: `pdf-test-${testWorkspaceId}`,
        createdBy: testUserId,
      })
      await addTestMember(client, testWorkspaceId, testUserId)
      await StreamRepository.insert(client, {
        id: testStreamId,
        workspaceId: testWorkspaceId,
        type: "scratchpad",
        visibility: "private",
        companionMode: "off",
        createdBy: testUserId,
      })
    })
  })

  afterAll(async () => {
    await pool.end()
  })

  describe("PdfPageExtractionRepository", () => {
    test.each(["insert", "insertMany", "update", "status", "conditionalStatus"] as const)(
      "should store PDF page content containing NUL through %s",
      async (operation) => {
        await withTestTransaction(pool, async (client) => {
          const attId = attachmentId()
          const pageId = pdfPageId()
          await AttachmentRepository.insert(client, {
            id: attId,
            workspaceId: testWorkspaceId,
            streamId: testStreamId,
            uploadedBy: testUserId,
            filename: "page-text.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            storagePath: "/test/page-text.pdf",
          })

          const page = {
            id: pageId,
            attachmentId: attId,
            workspaceId: testWorkspaceId,
            pageNumber: 1,
            classification: PdfPageClassifications.TEXT_RICH,
          }
          const content = {
            rawText: "Read\u0000 café\n第二行",
            ocrText: "OCR\u0000 Å",
            markdownContent: "# Tit\u0000le\n\nText",
            embeddedImages: [{ id: "image_1", storagePath: "page.png", caption: "Figure\u0000 résumé" }],
            errorMessage: "Page\u0000 warning",
          }
          const expected = {
            rawText: "Read café\n第二行",
            ocrText: "OCR Å",
            markdownContent: "# Title\n\nText",
            embeddedImages: [{ id: "image_1", storagePath: "page.png", caption: "Figure résumé" }],
            errorMessage: "Page warning",
          }

          if (operation === "insert") {
            await PdfPageExtractionRepository.insert(client, { ...page, ...content })
          } else if (operation === "insertMany") {
            await PdfPageExtractionRepository.insertMany(client, [{ ...page, ...content }])
          } else {
            await PdfPageExtractionRepository.insert(client, { ...page, ...expected })
            if (operation === "update") {
              await PdfPageExtractionRepository.update(client, testWorkspaceId, pageId, content)
            } else {
              await PdfPageExtractionRepository.updateProcessingStatus(
                client,
                testWorkspaceId,
                pageId,
                ProcessingStatuses.FAILED,
                {
                  errorMessage: content.errorMessage,
                  onlyIfStatusIn: operation === "conditionalStatus" ? [ProcessingStatuses.PENDING] : undefined,
                }
              )
            }
          }

          const found = await PdfPageExtractionRepository.findById(client, testWorkspaceId, pageId)
          expect({
            rawText: found?.rawText,
            ocrText: found?.ocrText,
            markdownContent: found?.markdownContent,
            embeddedImages: found?.embeddedImages,
            errorMessage: found?.errorMessage,
          }).toEqual(expected)

          if (operation === "update") {
            const cleared = await PdfPageExtractionRepository.update(client, testWorkspaceId, pageId, {
              rawText: null,
              markdownContent: null,
              embeddedImages: null,
              errorMessage: null,
            })
            expect({
              rawText: cleared?.rawText,
              ocrText: cleared?.ocrText,
              markdownContent: cleared?.markdownContent,
              embeddedImages: cleared?.embeddedImages,
              errorMessage: cleared?.errorMessage,
            }).toEqual({
              rawText: null,
              ocrText: expected.ocrText,
              markdownContent: null,
              embeddedImages: null,
              errorMessage: null,
            })
          }
        })
      }
    )

    test("updates processing status with conditions", async () => {
      const attId = attachmentId()
      const pageId = pdfPageId()

      await withTestTransaction(pool, async (client) => {
        await AttachmentRepository.insert(client, {
          id: attId,
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          uploadedBy: testUserId,
          filename: "status-test.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          storagePath: "/test/status-test.pdf",
        })

        await PdfPageExtractionRepository.insert(client, {
          id: pageId,
          attachmentId: attId,
          workspaceId: testWorkspaceId,
          pageNumber: 1,
          classification: "text_rich",
          processingStatus: "pending",
        })

        // Update should succeed when status matches
        const updated = await PdfPageExtractionRepository.updateProcessingStatus(
          client,
          testWorkspaceId,
          pageId,
          ProcessingStatuses.PROCESSING,
          { onlyIfStatusIn: [ProcessingStatuses.PENDING] }
        )
        expect(updated).toBe(true)

        // Update should fail when status doesn't match
        const notUpdated = await PdfPageExtractionRepository.updateProcessingStatus(
          client,
          testWorkspaceId,
          pageId,
          ProcessingStatuses.COMPLETED,
          { onlyIfStatusIn: [ProcessingStatuses.PENDING] }
        )
        expect(notUpdated).toBe(false)
      })
    })
  })

  describe("PdfProcessingJobRepository", () => {
    test("atomically increments pages completed", async () => {
      const attId = attachmentId()
      const jobId = pdfJobId()

      await withTestTransaction(pool, async (client) => {
        await AttachmentRepository.insert(client, {
          id: attId,
          workspaceId: testWorkspaceId,
          streamId: testStreamId,
          uploadedBy: testUserId,
          filename: "increment-test.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          storagePath: "/test/increment-test.pdf",
        })

        await PdfProcessingJobRepository.insert(client, {
          id: jobId,
          attachmentId: attId,
          workspaceId: testWorkspaceId,
          totalPages: 5,
          status: PdfJobStatuses.PROCESSING_PAGES,
        })

        // Increment completed pages
        const result1 = await PdfProcessingJobRepository.incrementPagesCompleted(client, testWorkspaceId, jobId)
        expect(result1.pagesCompleted).toBe(1)
        expect(result1.pagesFailed).toBe(0)
        expect(result1.totalPages).toBe(5)

        const result2 = await PdfProcessingJobRepository.incrementPagesCompleted(client, testWorkspaceId, jobId)
        expect(result2.pagesCompleted).toBe(2)

        const result3 = await PdfProcessingJobRepository.incrementPagesCompleted(client, testWorkspaceId, jobId)
        expect(result3.pagesCompleted).toBe(3)
      })
    })
  })
})
