import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  attachmentLocalPath,
  decryptAttachmentBytes,
  formatSizeLimit,
  SINGLE_REQUEST_UPLOAD_MAX_BYTES,
  type AttachmentRef,
} from "@threahq/bot-runtime-client"
import type { AttachmentSummary, StreamMessageSummary, ThreaClient } from "./client"

/** Inbound attachments land under `<cwd>/.threa-attachments/<invocationId>/<attachmentId>/`, fresh per turn. */
export const ATTACHMENT_DIR = ".threa-attachments"

export interface SelectedAttachment {
  attachment: AttachmentSummary
  messageId: string
  /** True when the attachment is on the message that triggered this turn. */
  isSource: boolean
}

export interface DownloadedAttachment extends SelectedAttachment {
  localPath: string
}

/** `oversized` attachments exceed the single-request limit and were not fetched. */
export interface InboundAttachments {
  downloaded: DownloadedAttachment[]
  oversized: SelectedAttachment[]
}

/** Attachments on the source and context messages, de-duplicated by id with the source message's first. */
export function selectInboundAttachments(
  messages: StreamMessageSummary[],
  sourceMessageId: string,
  contextMessageIds: readonly string[]
): SelectedAttachment[] {
  const inScope = new Set<string>([sourceMessageId, ...contextMessageIds])
  const ordered = [...messages].sort((a, b) => Number(b.id === sourceMessageId) - Number(a.id === sourceMessageId))
  const seen = new Set<string>()
  const selected: SelectedAttachment[] = []
  for (const message of ordered) {
    if (!inScope.has(message.id)) continue
    for (const attachment of message.attachments ?? []) {
      if (seen.has(attachment.id)) continue
      seen.add(attachment.id)
      selected.push({ attachment, messageId: message.id, isSource: message.id === sourceMessageId })
    }
  }
  return selected
}

/** The block appended to the channel event so Claude knows where the files landed. */
export function formatInboundAttachmentManifest(
  downloaded: DownloadedAttachment[],
  oversized: SelectedAttachment[] = []
): string {
  if (downloaded.length === 0 && oversized.length === 0) return ""
  const line = (entry: SelectedAttachment, where: string) => {
    const marker = entry.isSource ? " [attached to the message you just received]" : ""
    const { filename, mimeType, sizeBytes } = entry.attachment
    return `- ${filename} (${mimeType}, ${sizeBytes} bytes) ${where}${marker}`
  }
  const limit = formatSizeLimit(SINGLE_REQUEST_UPLOAD_MAX_BYTES)
  return [
    "Attachments saved into this session's working directory — read them from these paths:",
    ...downloaded.map((entry) => line(entry, `→ ${entry.localPath}`)),
    ...oversized.map((entry) =>
      line(
        entry,
        `not downloaded, over the ${limit} limit for automatic download: threa attachments download ${entry.attachment.id}`
      )
    ),
  ].join("\n")
}

const DOWNLOAD_TIMEOUT_MS = 60_000

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error ? signal.reason : new Error("attachment hydration aborted")
}

export async function fetchAttachmentBytes(
  url: string,
  timeoutMs = DOWNLOAD_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const timeout = AbortSignal.timeout(timeoutMs)
  const response = await fetch(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout })
  if (!response.ok) throw new Error(`download failed with ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  throwIfAborted(signal)
  return bytes
}

/** A per-attachment failure is logged and skipped unless `strict` is set. */
export async function downloadInboundAttachments(
  client: Pick<ThreaClient, "listStreamMessages" | "getAttachmentDownloadUrl">,
  params: {
    streamId: string
    sourceMessageId: string
    contextMessageIds: readonly string[]
    invocationId: string
    cwd: string
    scanLimit: number
    log: (message: string) => void
    /** Live canonical rebuilds fail instead of acknowledging a partial file set. */
    strict?: boolean
    signal?: AbortSignal
  }
): Promise<InboundAttachments> {
  throwIfAborted(params.signal)
  const messages = await client.listStreamMessages(params.streamId, { limit: params.scanLimit })
  throwIfAborted(params.signal)
  const selected = selectInboundAttachments(messages, params.sourceMessageId, params.contextMessageIds)
  const dir = join(params.cwd, ATTACHMENT_DIR, params.invocationId)
  const downloaded: DownloadedAttachment[] = []
  const oversized: SelectedAttachment[] = []
  for (const item of selected) {
    if (item.attachment.sizeBytes > SINGLE_REQUEST_UPLOAD_MAX_BYTES) {
      oversized.push(item)
      continue
    }
    try {
      throwIfAborted(params.signal)
      const url = await client.getAttachmentDownloadUrl(item.attachment.id)
      const bytes = await fetchAttachmentBytes(url, DOWNLOAD_TIMEOUT_MS, params.signal)
      const localPath = attachmentLocalPath(dir, item.attachment.id, item.attachment.filename)
      mkdirSync(dirname(localPath), { recursive: true })
      writeFileSync(localPath, bytes)
      throwIfAborted(params.signal)
      downloaded.push({ ...item, localPath })
    } catch (error) {
      if (params.strict || params.signal?.aborted) throw error
      params.log(`attachment ${item.attachment.id} download failed: ${String(error)}`)
    }
  }
  return { downloaded, oversized }
}

export interface SealedInboundRef {
  ref: AttachmentRef
  isSource: boolean
}

/** The sealed counterpart of `selectInboundAttachments`: de-duplicates decrypted refs by attachment id, prompt refs first. */
export function selectSealedInboundRefs(
  promptRefs: readonly AttachmentRef[],
  historyRefs: readonly AttachmentRef[]
): SealedInboundRef[] {
  const seen = new Set<string>()
  const selected: SealedInboundRef[] = []
  for (const { refs, isSource } of [
    { refs: promptRefs, isSource: true },
    { refs: historyRefs, isSource: false },
  ]) {
    for (const ref of refs) {
      if (seen.has(ref.attachmentId)) continue
      seen.add(ref.attachmentId)
      selected.push({ ref, isSource })
    }
  }
  return selected
}

/**
 * Decrypts locally with each ref's key/iv, so plaintext never transits the server, and
 * writes the file under its real name. A per-attachment failure is logged and skipped
 * unless `strict` is set.
 */
export async function downloadSealedInboundAttachments(
  client: Pick<ThreaClient, "getAttachmentDownloadUrl">,
  params: {
    refs: SealedInboundRef[]
    invocationId: string
    cwd: string
    log: (message: string) => void
    /** Live canonical rebuilds fail instead of acknowledging a partial file set. */
    strict?: boolean
    signal?: AbortSignal
  }
): Promise<DownloadedAttachment[]> {
  throwIfAborted(params.signal)
  if (params.refs.length === 0) return []
  const dir = join(params.cwd, ATTACHMENT_DIR, params.invocationId)
  const downloaded: DownloadedAttachment[] = []
  for (const { ref, isSource } of params.refs) {
    try {
      throwIfAborted(params.signal)
      const url = await client.getAttachmentDownloadUrl(ref.attachmentId)
      const ciphertext = await fetchAttachmentBytes(url, DOWNLOAD_TIMEOUT_MS, params.signal)
      const plaintext = await decryptAttachmentBytes({ ciphertext, key: ref.key, iv: ref.iv })
      throwIfAborted(params.signal)
      const localPath = attachmentLocalPath(dir, ref.attachmentId, ref.filename)
      mkdirSync(dirname(localPath), { recursive: true })
      writeFileSync(localPath, plaintext)
      downloaded.push({
        attachment: { id: ref.attachmentId, filename: ref.filename, mimeType: ref.mimeType, sizeBytes: ref.sizeBytes },
        messageId: "",
        isSource,
        localPath,
      })
    } catch (error) {
      if (params.strict || params.signal?.aborted) throw error
      params.log(`sealed attachment ${ref.attachmentId} download failed: ${String(error)}`)
    }
  }
  return downloaded
}
