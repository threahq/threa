import type { Pool } from "pg"
import { AttachmentSafetyStatuses, StreamConnectionStates } from "@threahq/types"
import type { JobHandler, OnDLQHook } from "@threahq/backend-common"
import type { StreamConnectionCopyAttachmentJobData } from "../../lib/queue"
import { logger } from "../../lib/logger"
import type { StorageProvider } from "../../lib/storage/s3-client"
import { readInWindows } from "../../lib/storage/windowed-read"
import { AttachmentRepository, maxReservableSizeBytes, storedContentType, type AttachmentService } from "../attachments"
import type { FeatureFlagService } from "../feature-flags"
import type { BridgeClient } from "./bridge-client"
import { StreamConnectionRepository } from "./repository"

const DOWNLOAD_TIMEOUT_FLOOR_MS = 60_000
/** ~256 KB/s. A transfer slower than this counts as stalled, so a large file gets a proportionally longer budget. */
const MIN_DOWNLOAD_BYTES_PER_MS = 256

/** How long one copy of a file this size may take. The other side signs its download URL to outlive it. */
export function copyDownloadBudgetMs(sizeBytes: number): number {
  return DOWNLOAD_TIMEOUT_FLOOR_MS + Math.ceil(sizeBytes / MIN_DOWNLOAD_BYTES_PER_MS)
}

interface Dependencies {
  pool: Pool
  bridgeClient: BridgeClient
  attachmentService: AttachmentService
  storage: StorageProvider
  featureFlagService: FeatureFlagService
}

/**
 * Copies one file the other side of a connection holds into this region's own
 * storage: a host's file into the partner's copy, or a partner member's file
 * into the host's channel. The bridge call and the download run outside any
 * transaction (INV-41); the row settles in a short one afterwards. A file the
 * other side has not finished with yet fails the job so the queue retries it.
 */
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
    const largeUploads = await deps.featureFlagService.getWorkspaceFlag(workspaceId, "largeUploads")
    if (attachment.sizeBytes > maxReservableSizeBytes({ e2e: false, flagOn: largeUploads === "on" })) {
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

/** A copy that ran out of retries shows as failed rather than uploading forever. */
export function createStreamConnectionCopyAttachmentOnDLQ(deps: {
  attachmentService: AttachmentService
}): OnDLQHook<StreamConnectionCopyAttachmentJobData> {
  return async (querier, job) => {
    await deps.attachmentService.settleCopyInTransaction(querier, job.data.workspaceId, job.data.attachmentId, "failed")
  }
}

/** Throws on any length but the declared one, so a wrong-size source never completes an upload. */
function openDownload(url: string, sizeBytes: number): AsyncIterable<Uint8Array> {
  const signal = AbortSignal.timeout(copyDownloadBudgetMs(sizeBytes))
  const wrongSize = (found: number) =>
    new Error(
      found > sizeBytes
        ? `Remote file is larger than the ${sizeBytes} bytes its message declares`
        : `Remote file is ${found} bytes, not the ${sizeBytes} its message declares`
    )
  // Pinned to the first window's version: a source replaced mid-copy fails the job instead of mixing bytes.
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
    // An empty file has no byte range to ask for.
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

// Not `for await` over the body: Bun's ReadableStream async iterator intermittently throws while the consumer awaits a part upload.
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
