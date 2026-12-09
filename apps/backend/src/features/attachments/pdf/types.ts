import type { Pool } from "pg"
import type { AI } from "@threahq/agent-runtime"
import type { StorageProvider } from "../../../lib/storage/s3-client"
import type { ThreaQueueManager } from "../../../lib/queue"

export interface PdfProcessingServiceDeps {
  pool: Pool
  ai: AI
  storage: StorageProvider
  jobQueue: ThreaQueueManager
}

export interface PdfProcessingServiceLike {
  prepare(workspaceId: string, attachmentId: string): Promise<void>

  processPage(workspaceId: string, attachmentId: string, pageNumber: number, pdfJobId: string): Promise<void>

  assemble(workspaceId: string, attachmentId: string, pdfJobId: string): Promise<void>
}
