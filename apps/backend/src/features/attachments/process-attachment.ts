import type { Pool } from "pg"
import { withClient, withTransaction } from "../../db"
import { extractionId } from "../../lib/id"
import { AttachmentRepository, type Attachment } from "./repository"
import { AttachmentExtractionRepository, type InsertAttachmentExtractionParams } from "./extraction-repository"
import { ProcessingStatuses } from "@threahq/types"
import { logger } from "../../lib/logger"
import { OutboxRepository } from "../../lib/outbox"

export type ExtractionData = Omit<InsertAttachmentExtractionParams, "id" | "attachmentId" | "workspaceId">

export async function processAttachment(
  pool: Pool,
  workspaceId: string,
  attachmentId: string,
  callback: (attachment: Attachment) => Promise<ExtractionData | null>
): Promise<void> {
  const log = logger.child({ attachmentId })

  const attachment = await withClient(pool, async (client) => {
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
      log.info({ currentStatus: att.processingStatus }, "Attachment already completed/skipped, skipping")
      return null
    }

    return att
  })

  if (!attachment) {
    return
  }

  const extractionData = await callback(attachment)

  if (extractionData === null) {
    await AttachmentRepository.updateProcessingStatus(pool, workspaceId, attachmentId, ProcessingStatuses.SKIPPED)
    return
  }

  await withTransaction(pool, async (client) => {
    await AttachmentExtractionRepository.insert(client, {
      id: extractionId(),
      attachmentId,
      workspaceId,
      ...extractionData,
    })

    await AttachmentRepository.updateProcessingStatus(client, workspaceId, attachmentId, ProcessingStatuses.COMPLETED)

    await OutboxRepository.insert(client, "attachment:extraction_completed", {
      workspaceId,
      attachmentId,
      contentType: extractionData.contentType,
    })
  })

  log.info("Attachment extraction saved successfully")
}
