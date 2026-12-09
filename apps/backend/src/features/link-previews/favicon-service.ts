import type { Pool } from "pg"
import sharp from "sharp"
import { logger } from "@threahq/backend-common"
import { linkFaviconHost, resolveFetchUserAgent } from "@threahq/types"
import { OutboxRepository } from "../../lib/outbox"
import { LinkFaviconRepository } from "./favicon-repository"
import { isBlockedUrl } from "./url-utils"
import {
  FAVICON_FETCH_TIMEOUT_MS,
  FAVICON_RETRY_TTL_MS,
  FAVICON_TTL_MS,
  MAX_FAVICON_BYTES,
  SVG_FAVICON_SIZE,
} from "./config"

const log = logger.child({ module: "link-favicon-service" })

export interface LinkFaviconServiceDeps {
  pool: Pool
}

export interface LinkFaviconIcon {
  contentType: string
  bytes: Uint8Array
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b)
}

export function sniffFaviconType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png"
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg"
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "image/webp"
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon"
  return null
}

/**
 * An SVG icon is drawn to PNG: an SVG served from the app origin is a document that can carry script, so it is never
 * stored as SVG. Anything sharp reads that is not SVG stays unsupported.
 */
async function rasterizeSvgIcon(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    // Header only: the pixel limit would refuse a large viewBox that renders small once scaled.
    const { format, width, height } = await sharp(bytes, { limitInputPixels: false }).metadata()
    if (format !== "svg" || !width || !height) return null
    // Scales librsvg's 72 dpi size so the longer side renders at SVG_FAVICON_SIZE; sharp refuses a density below 1.
    const density = Math.max(1, (72 * SVG_FAVICON_SIZE) / Math.max(width, height))
    return await sharp(bytes, { density })
      .resize(SVG_FAVICON_SIZE, SVG_FAVICON_SIZE, { fit: "inside" })
      .png()
      .toBuffer()
  } catch {
    // INV-11-allow: an icon sharp cannot rasterize is unsupported, the preview renders without it
    return null
  }
}

async function toStoredIcon(bytes: Uint8Array): Promise<LinkFaviconIcon | null> {
  const contentType = sniffFaviconType(bytes)
  if (contentType) return { contentType, bytes }
  const png = await rasterizeSvgIcon(bytes)
  return png && { contentType: "image/png", bytes: png }
}

async function readCapped(response: Response): Promise<Uint8Array | null> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > MAX_FAVICON_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total)
}

async function fetchIcon(url: string, signal: AbortSignal): Promise<LinkFaviconIcon | null> {
  if (!linkFaviconHost(url) || isBlockedUrl(url)) {
    log.debug({ url }, "Favicon candidate skipped: not a fetchable address")
    return null
  }
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { "User-Agent": resolveFetchUserAgent("Link Preview", url), Accept: "image/*" },
      signal,
      redirect: "follow",
    })
    if (response.url && isBlockedUrl(response.url)) {
      response.body?.cancel()
      log.warn({ url, redirectedTo: response.url }, "Favicon candidate redirected to a blocked address")
      return null
    }
    if (!response.ok) {
      response.body?.cancel()
      log.debug({ url, status: response.status }, "Favicon candidate answered with an error status")
      return null
    }
    const bytes = await readCapped(response)
    const icon = bytes && (await toStoredIcon(bytes))
    if (!icon) {
      log.debug({ url, oversize: !bytes }, "Favicon candidate is not a supported image within the size cap")
    }
    return icon
  } catch (err) {
    log.debug({ err, url }, "Favicon candidate fetch failed")
    return null
  }
}

export class LinkFaviconService {
  private readonly pool: Pool
  private readonly refreshes = new Map<string, Promise<boolean>>()

  constructor(deps: LinkFaviconServiceDeps) {
    this.pool = deps.pool
  }

  /**
   * Resolves whether the host has an icon. Concurrent calls for one host share a single refresh: links in a message
   * hydrate in parallel. `retryMiss` refetches a host whose remembered miss has not expired yet, so it never joins a
   * refresh that would answer from that miss.
   */
  async ensureForPage(
    workspaceId: string,
    pageUrl: string,
    declaredIconUrl: string | null,
    { retryMiss = false }: { retryMiss?: boolean } = {}
  ): Promise<boolean> {
    const host = linkFaviconHost(pageUrl)
    if (!host) return false

    const key = `${workspaceId} ${host} ${retryMiss}`
    let refresh = this.refreshes.get(key)
    if (!refresh) {
      refresh = this.refresh(workspaceId, host, pageUrl, declaredIconUrl, retryMiss).finally(() =>
        this.refreshes.delete(key)
      )
      this.refreshes.set(key, refresh)
    }
    return refresh
  }

  /** Announces a stored icon to the doc's readers, so editors showing the doc redraw its links without a reload. */
  async ensureForDoc(
    workspaceId: string,
    docId: string | undefined,
    pageUrl: string,
    declaredIconUrl: string | null
  ): Promise<void> {
    const host = linkFaviconHost(pageUrl)
    if (!(await this.ensureForPage(workspaceId, pageUrl, declaredIconUrl)) || !docId || !host) return
    await OutboxRepository.insert(this.pool, "link_favicon:ready", { workspaceId, streamId: docId, host })
  }

  private async refresh(
    workspaceId: string,
    host: string,
    pageUrl: string,
    declaredIconUrl: string | null,
    retryMiss: boolean
  ): Promise<boolean> {
    const existing = await LinkFaviconRepository.find(this.pool, workspaceId, host)
    const fresh = existing && existing.expiresAt.getTime() > Date.now()
    const retrying = retryMiss && existing?.bytes === null
    if (fresh && !retrying) return existing.bytes !== null

    const signal = AbortSignal.timeout(FAVICON_FETCH_TIMEOUT_MS)
    // The host's own icon first: a redirecting host (a link shortener) hands us its destination's
    // declared icon, which would otherwise be cached under the shortener's name.
    const candidates = new Set([`${new URL(pageUrl).origin}/favicon.ico`])
    if (declaredIconUrl) candidates.add(declaredIconUrl)
    for (const candidate of candidates) {
      const icon = await fetchIcon(candidate, signal)
      if (icon) {
        await LinkFaviconRepository.storeIcon(this.pool, {
          workspaceId,
          host,
          contentType: icon.contentType,
          bytes: icon.bytes,
          expiresAt: new Date(Date.now() + FAVICON_TTL_MS),
        })
        return true
      }
    }

    await LinkFaviconRepository.recordMiss(this.pool, {
      workspaceId,
      host,
      expiresAt: new Date(Date.now() + FAVICON_RETRY_TTL_MS),
    })
    // A miss keeps an expired icon's bytes, which are still served.
    return existing?.bytes != null
  }

  /**
   * The access check runs first and alone, so a host the user cannot see and a host nobody linked
   * take the same path to the same answer.
   */
  async getIcon(workspaceId: string, userId: string, host: string): Promise<LinkFaviconIcon | null> {
    if (!(await LinkFaviconRepository.isHostLinkedInReadableStream(this.pool, workspaceId, userId, host))) return null
    const row = await LinkFaviconRepository.find(this.pool, workspaceId, host)
    if (!row?.bytes || !row.contentType) return null
    return { contentType: row.contentType, bytes: row.bytes }
  }
}
