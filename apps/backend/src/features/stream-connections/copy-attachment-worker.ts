import type { Pool } from "pg"
import { AttachmentSafetyStatuses, StreamConnectionStates } from "@threahq/types"
import type { JobHandler, OnDLQHook } from "@threahq/backend-common"
import type { StreamConnectionCopyAttachmentJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { readInWindows } from "../../lib/storage/windowed-read"
import { AttachmentRepository, maxReservableSizeBytes, storedContentType, type AttachmentService } from "../attachments"
import type { BridgeClient } from "./bridge-client"
import { StreamConnectionRepository } from "./repository"

const DOWNLOAD_TIMEOUT_FLOOR_MS = 60_000
const MIN_DOWNLOAD_BYTES_PER_MS = 256

export function copyDownloadBudgetMs(sizeBytes: number): number {
  return DOWNLOAD_TIMEOUT_FLOOR_MS + Math.ceil(sizeBytes / MIN_DOWNLOAD_BYTES_PER_MS)
}

interface Dependencies {
  pool: Pool
  bridgeClient: BridgeClient
  attachmentService: AttachmentService
  storage: StorageProvider
}

export function createStreamConnectionCopyAttachmentWorker(
  deps: Dependencies
): JobHandler<StreamConnectionCopyAttachmentJobData> {
  return async (job) => {
    const { workspaceId, connectionId, attachmentId } = job.data
    const attachment = await AttachmentRepository.findById(deps.pool, workspaceId, attachmentId)
    if (attachment?.safetyStatus !== AttachmentSafetyStatuses.PENDING_UPLOAD) {
      logger.info({ ...job.data }, "Skipped a shared channel file copy: the file is not awaiting its bytes")
      return
    }
    const connection = await StreamConnectionRepository.findById(deps.pool, workspaceId, connectionId)
    if (connection?.state !== StreamConnectionStates.ACTIVE || !connection.remoteWorkspaceId) {
      logger.info({ ...job.data }, "Gave up a shared channel file copy: the connection is not active")
      await deps.attachmentService.settleCopy(workspaceId, attachmentId, "failed")
      return
    }
    if (attachment.sizeBytes > maxReservableSizeBytes({ e2e: false })) {
      logger.warn(
        { ...job.data, sizeBytes: attachment.sizeBytes },
        "Gave up a shared channel file copy: it is over this region's size cap"
      )
      await deps.attachmentService.settleCopy(workspaceId, attachmentId, "failed")
      return
    }

    const answer = await deps.bridgeClient.getAttachment(
      { workspaceId: connection.remoteWorkspaceId, connectionId, callerWorkspaceId: workspaceId },
      attachmentId
    )
    switch (answer.status) {
      case "pending":
        throw new Error(`The other side has not finished attachment ${attachmentId}`)
      case "blocked":
        await deps.attachmentService.settleCopy(workspaceId, attachmentId, "quarantined")
        return
      case "failed":
        await deps.attachmentService.settleCopy(workspaceId, attachmentId, "failed")
        return
      case "ready": {
        const body = openDownload(answer.url, attachment.sizeBytes)
        const contentType = storedContentType(attachment.mimeType)
        if (attachment.sizeBytes === 0) {
          await Array.fromAsync(body)
          await deps.storage.putObject(attachment.storagePath, Buffer.alloc(0), contentType)
        } else {
          await deps.storage.putObjectStream(attachment.storagePath, body, contentType)
        }
        await deps.attachmentService.settleCopy(workspaceId, attachmentId, "clean")
        return
      }
    }
  }
}

export function createStreamConnectionCopyAttachmentOnDLQ(deps: {
  attachmentService: AttachmentService
}): OnDLQHook<StreamConnectionCopyAttachmentJobData> {
  return async (querier, job) => {
    await deps.attachmentService.settleCopyInTransaction(querier, job.data.workspaceId, job.data.attachmentId, "failed")
  }
}

function openDownload(url: string, sizeBytes: number): AsyncIterable<Uint8Array> {
  const signal = AbortSignal.timeout(copyDownloadBudgetMs(sizeBytes))
  const wrongSize = (found: number) =>
    new Error(
      found > sizeBytes
        ? `Remote file is larger than the ${sizeBytes} bytes its message declares`
        : `Remote file is ${found} bytes, not the ${sizeBytes} its message declares`
    )
  let etag: string | null = null
  const request = async (range?: string) => {
    const headers: Record<string, string> = {}
    if (range) headers.Range = range
    if (etag) headers["If-Match"] = etag
    const res = await fetch(url, { signal, headers })
    const found = Number(range ? res.headers.get("content-range")?.split("/")[1] : res.headers.get("content-length"))
    if (res.status === (range ? 206 : 200) && found === sizeBytes) {
      etag ??= res.headers.get("etag")
      return readBody(res)
    }
    await res.body?.cancel()
    if (res.status === 206) throw wrongSize(found)
    throw new Error(`Remote storage answered ${res.status}${range ? " to a range request" : ""}`)
  }
  return (async function* () {
    const chunks =
      sizeBytes === 0
        ? await request()
        : readInWindows(0, sizeBytes - 1, (start, end) => request(`bytes=${start}-${end}`))
    let received = 0
    for await (const chunk of chunks) {
      received += chunk.byteLength
      yield chunk
    }
    if (received !== sizeBytes) throw wrongSize(received)
  })()
}

async function* readBody(res: Response): AsyncGenerator<Uint8Array> {
  const reader = res.body?.getReader()
  try {
    while (reader) {
      const { done, value } = await reader.read()
      if (done) break
      yield value
    }
  } finally {
    await reader?.cancel()
    reader?.releaseLock()
  }
}
