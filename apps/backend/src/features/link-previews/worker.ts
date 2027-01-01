import { logger, safeErrorCode, type Job, type JobHandler } from "@threahq/backend-common"
import type { LinkPreviewExtractJobData } from "../../lib/queue/job-queue"
import type { LinkPreviewService } from "./service"
import type { LinkFaviconService } from "./favicon-service"
import type { LinkPreview, UpdateLinkPreviewParams } from "./repository"
import { detectContentType, isBlockedUrl, parseGitHubUrl, parseLinearUrl } from "./url-utils"
import { fetchGitHubPreview } from "./github-preview"
import { fetchLinearPreview } from "./linear-preview"
import { buildVideoPreviewParams, detectVideoProvider } from "./video-preview"
import {
  FETCH_TIMEOUT_MS,
  FETCH_USER_AGENT,
  MAX_DESCRIPTION_LENGTH,
  MAX_HTML_BYTES,
  MAX_TITLE_LENGTH,
  OEMBED_PROVIDERS,
} from "./config"
import { isInAppLinkContentType, isRedditUrl, linkFaviconHost, resolveFetchUserAgent } from "@threahq/types"
import type { WorkspaceIntegrationService } from "../workspace-integrations"

const log = logger.child({ module: "link-preview-worker" })
const TWITTER_IMAGE_FETCH_USER_AGENT = "Twitterbot/1.0"

interface WorkerDeps {
  linkPreviewService: LinkPreviewService
  linkFaviconService: LinkFaviconService
  workspaceIntegrationService: WorkspaceIntegrationService
}

interface OEmbedResponse {
  title?: string
  author_name?: string
  provider_name?: string
  thumbnail_url?: string
  html?: string
  width?: number
  height?: number
}

async function tryOEmbed(url: string): Promise<UpdateLinkPreviewParams | null> {
  const provider = OEMBED_PROVIDERS.find((p) => p.pattern.test(url))
  if (!provider) return null

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    const oembedUrl = `${provider.endpoint}?format=json&url=${encodeURIComponent(url)}`
    const response = await fetch(oembedUrl, {
      headers: { "User-Agent": FETCH_USER_AGENT, Accept: "application/json" },
      signal: controller.signal,
    })

    if (!response.ok) {
      response.body?.cancel()
      return null
    }

    const data = (await response.json()) as OEmbedResponse
    const oembedDescription = extractOEmbedDescription(data.html)
    const isTwitterProvider = (data.provider_name ?? "").toLowerCase() === "twitter"
    const fallbackTitle = isTwitterProvider ? (data.author_name ?? null) : null
    let fallbackImageUrl = isTwitterProvider ? await fetchOEmbedFallbackImage(url) : null
    if (!fallbackImageUrl && isTwitterProvider) {
      fallbackImageUrl = await fetchLinkedOEmbedImage(data.html)
    }

    let faviconUrl: string | null = null
    try {
      faviconUrl = `${new URL(url).origin}/favicon.ico`
    } catch {}

    const videoMatch = detectVideoProvider(url)
    if (videoMatch) {
      return buildVideoPreviewParams(
        videoMatch,
        url,
        {
          title: data.title ?? null,
          posterUrl: data.thumbnail_url ?? null,
          authorName: data.author_name ?? null,
          width: data.width ?? null,
          height: data.height ?? null,
          siteName: data.provider_name ?? null,
          faviconUrl,
        },
        new Date().toISOString()
      )
    }

    return {
      title: (data.title ?? fallbackTitle)?.slice(0, MAX_TITLE_LENGTH) ?? null,
      description: oembedDescription?.slice(0, MAX_DESCRIPTION_LENGTH) ?? null,
      imageUrl: data.thumbnail_url ?? fallbackImageUrl,
      faviconUrl,
      siteName: data.provider_name ?? null,
      contentType: "website",
      status: "completed",
      expiresAt: hoursFromNow(24),
    }
  } catch (err) {
    log.debug({ err, url }, "oEmbed fetch failed, falling back to HTML")
    return null
  } finally {
    clearTimeout(timeout)
  }
}

export function extractOEmbedDescription(html: string | undefined): string | null {
  if (!html) return null

  const paragraphMatch = html.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)
  const candidate = paragraphMatch?.[1] ?? html
  const withoutTags = candidate.replace(/<[^>]+>/g, " ")
  const decoded = decode(withoutTags)
  const compact = decoded?.replace(/\s+/g, " ").trim() ?? null
  return compact || null
}

function extractOEmbedLinkHrefs(html: string | undefined): string[] {
  if (!html) return []
  const urls: string[] = []
  const hrefRegex = /<a\b[^>]*href=(["'])(.*?)\1/gi
  let match: RegExpExecArray | null
  while ((match = hrefRegex.exec(html)) !== null) {
    const href = match[2]?.trim()
    if (href?.startsWith("http://") || href?.startsWith("https://")) {
      urls.push(href)
    }
  }
  return urls
}

async function fetchLinkedOEmbedImage(html: string | undefined): Promise<string | null> {
  const urls = extractOEmbedLinkHrefs(html)
  const seen = new Set<string>()
  const supported = /^(https?:\/\/(?:t\.co|pic\.twitter\.com|x\.com|twitter\.com)\/)/i

  for (const candidate of urls) {
    if (seen.has(candidate)) continue
    seen.add(candidate)
    if (!supported.test(candidate)) continue

    const imageUrl = await fetchOEmbedFallbackImage(candidate)
    if (imageUrl) return imageUrl
  }

  return null
}

async function fetchOEmbedFallbackImage(url: string): Promise<string | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": TWITTER_IMAGE_FETCH_USER_AGENT,
        Accept: "text/html, application/xhtml+xml, */*",
      },
      signal: controller.signal,
      redirect: "follow",
    })

    if (!response.ok) {
      response.body?.cancel()
      return null
    }

    const contentTypeHeader = response.headers.get("content-type") ?? ""
    if (contentTypeHeader.startsWith("image/")) {
      response.body?.cancel()
      return response.url || url
    }
    if (!contentTypeHeader.includes("text/html") && !contentTypeHeader.includes("application/xhtml")) {
      response.body?.cancel()
      return null
    }

    const html = await response.text()
    const metadata = await parseHtmlMeta(html.slice(0, MAX_HTML_BYTES), response.url || url)
    return metadata.imageUrl ?? null
  } catch {
    // INV-11-allow: best-effort og:image fetch, the preview renders without an image
    return null
  } finally {
    clearTimeout(timeout)
  }
}

function withoutFragment(url: string): string {
  return url.split("#", 1)[0]
}

export async function fetchGenericMetadata(pageUrl: string): Promise<UpdateLinkPreviewParams> {
  const url = withoutFragment(pageUrl)

  if (isBlockedUrl(url)) {
    log.warn({ host: linkFaviconHost(url) }, "Blocked SSRF attempt in fetchMetadata")
    return { status: "failed", expiresAt: minutesFromNow(1) }
  }

  const oembedResult = await tryOEmbed(url)
  if (oembedResult) return oembedResult

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent": resolveFetchUserAgent("Link Preview", url),
        Accept: "text/html, application/xhtml+xml, */*",
      },
      signal: controller.signal,
      redirect: "follow",
    })

    if (response.url && isBlockedUrl(response.url)) {
      log.warn(
        { host: linkFaviconHost(url), finalHost: linkFaviconHost(response.url) },
        "Redirect led to blocked internal URL"
      )
      response.body?.cancel()
      return { status: "failed", expiresAt: minutesFromNow(1) }
    }

    if (!response.ok) {
      log.warn(
        { host: linkFaviconHost(url), status: response.status },
        "Link preview fetch returned non-2xx; will retry"
      )
      response.body?.cancel()
      return { status: "failed", expiresAt: minutesFromNow(1) }
    }

    const contentTypeHeader = response.headers.get("content-type") ?? ""

    if (contentTypeHeader.startsWith("image/")) {
      response.body?.cancel()
      return {
        contentType: "image",
        status: "completed",
        expiresAt: hoursFromNow(24),
      }
    }

    if (contentTypeHeader.includes("application/pdf")) {
      response.body?.cancel()
      const disposition = response.headers.get("content-disposition") ?? ""
      const filenameMatch = disposition.match(/filename[*]?="?([^";]+)"?/)
      const filename = filenameMatch?.[1] ?? new URL(url).pathname.split("/").pop() ?? "Document"

      return {
        title: decodeURIComponent(filename).replace(/\.pdf$/i, ""),
        contentType: "pdf",
        status: "completed",
        expiresAt: hoursFromNow(24),
      }
    }

    if (!contentTypeHeader.includes("text/html") && !contentTypeHeader.includes("application/xhtml")) {
      response.body?.cancel()
      return { status: "completed", contentType: detectContentType(url), expiresAt: hoursFromNow(24) }
    }

    const reader = response.body?.getReader()
    if (!reader) return { status: "failed", expiresAt: minutesFromNow(1) }

    const chunks: Uint8Array[] = []
    let totalBytes = 0
    let asciiTail = ""
    const HEAD_CLOSE = "</head>"
    const TAIL_WINDOW = 4096
    const META_SIGNAL =
      /<title[\s>]|og:title|twitter:title|og:image|twitter:image|og:description|twitter:description|name=["']?description["'\s>]/i
    let seenMeta = false

    try {
      while (totalBytes < MAX_HTML_BYTES) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        totalBytes += value.byteLength

        const chunkStr = new TextDecoder("latin1").decode(value)
        if (!seenMeta && META_SIGNAL.test(chunkStr)) seenMeta = true

        asciiTail += chunkStr
        if (asciiTail.length > TAIL_WINDOW) asciiTail = asciiTail.slice(-TAIL_WINDOW)
        if (seenMeta && asciiTail.toLowerCase().includes(HEAD_CLOSE)) break
      }
    } finally {
      reader.cancel()
    }

    const bytes = concatChunks(chunks, totalBytes)
    const html = decodeHtmlBytes(bytes, contentTypeHeader)
    const metadata = await parseHtmlMeta(html, url)

    if (isRedditUrl(url) && !metadata.imageUrl && !metadata.description) {
      log.warn({ host: linkFaviconHost(url) }, "Reddit served anti-bot interstitial; marking preview failed for retry")
      return { status: "failed", expiresAt: minutesFromNow(30) }
    }

    const videoMatch = detectVideoProvider(url)
    if (videoMatch && metadata.status === "completed") {
      return buildVideoPreviewParams(
        videoMatch,
        url,
        {
          title: metadata.title ?? null,
          posterUrl: metadata.imageUrl ?? null,
          authorName: null,
          width: null,
          height: null,
          siteName: metadata.siteName ?? null,
          faviconUrl: metadata.faviconUrl ?? null,
        },
        new Date().toISOString()
      )
    }

    return metadata
  } catch (err) {
    log.warn(
      {
        host: linkFaviconHost(url),
        errorName: err instanceof Error ? err.name : typeof err,
        errorCode: safeErrorCode(err),
      },
      "Failed to fetch link preview metadata"
    )
    return { status: "failed", expiresAt: minutesFromNow(1) }
  } finally {
    clearTimeout(timeout)
  }
}

export async function parseHtmlMeta(html: string, url: string): Promise<UpdateLinkPreviewParams> {
  const meta: Record<string, string> = {}
  let titleText = ""
  let titleIndex = -1
  let faviconHref = ""

  const rewriter = new HTMLRewriter()
    .on("meta", {
      element(el) {
        const content = el.getAttribute("content")
        if (!content) return

        const property = el.getAttribute("property")
        if (property) {
          if (!meta[property]) meta[property] = content
          return
        }

        const name = el.getAttribute("name")
        if (name) {
          if (!meta[name]) meta[name] = content
        }
      },
    })
    .on("title", {
      element() {
        titleIndex++
      },
      text(chunk) {
        if (titleIndex === 0) titleText += chunk.text
      },
    })
    .on('link[rel="icon"], link[rel="shortcut icon"]', {
      element(el) {
        if (!faviconHref) {
          faviconHref = el.getAttribute("href") ?? ""
        }
      },
    })

  await rewriter.transform(new Response(html)).text()

  const title = decode(meta["og:title"]) ?? decode(meta["twitter:title"]) ?? decode(titleText.trim() || undefined)
  const description =
    decode(meta["og:description"]) ?? decode(meta["twitter:description"]) ?? decode(meta["description"]) ?? null
  const imageUrl = decode(meta["og:image"]) ?? decode(meta["twitter:image"]) ?? null
  const siteName = decode(meta["og:site_name"]) ?? fallbackSiteName(url)
  const fallbackTitle = !title && !description && !imageUrl ? fallbackTitleFromUrl(url) : null

  let faviconUrl: string | null = null
  if (faviconHref) {
    faviconUrl = resolveUrl(faviconHref, url)
  } else {
    try {
      faviconUrl = `${new URL(url).origin}/favicon.ico`
    } catch {}
  }

  return {
    title: (title ?? fallbackTitle)?.slice(0, MAX_TITLE_LENGTH) ?? null,
    description: description?.slice(0, MAX_DESCRIPTION_LENGTH) ?? null,
    imageUrl: imageUrl ? resolveUrl(imageUrl, url) : null,
    faviconUrl,
    siteName,
    contentType: "website",
    status: "completed",
    expiresAt: hoursFromNow(24),
  }
}

function fallbackSiteName(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "")
  } catch {
    return null
  }
}

function fallbackTitleFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url)
    const cleanedPath = parsed.pathname.replace(/\/+$/, "")
    const lastSegment = cleanedPath.split("/").filter(Boolean).at(-1)
    if (!lastSegment) return parsed.hostname.replace(/^www\./, "")

    const decoded = decodeURIComponent(lastSegment).replace(/[-_]+/g, " ").trim()
    return decoded || parsed.hostname.replace(/^www\./, "")
  } catch {
    return null
  }
}

function decode(value: string | undefined): string | null {
  if (!value) return null
  return value
    .replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, "\u00A0")
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&rsquo;/g, "’")
    .replace(/&lsquo;/g, "‘")
    .replace(/&hellip;/g, "…")
    .replace(/&ldquo;/g, "“")
    .replace(/&rdquo;/g, "”")
}

export function detectCharset(contentTypeHeader: string, bytes: Uint8Array): string {
  const headerMatch = contentTypeHeader.match(/charset\s*=\s*"?([^";\s]+)"?/i)
  if (headerMatch?.[1]) return headerMatch[1].toLowerCase()

  const sampleLen = Math.min(bytes.byteLength, 4096)
  const sample = new TextDecoder("latin1").decode(bytes.subarray(0, sampleLen))

  const metaMatch = sample.match(/<meta\b[^>]*?charset\s*=\s*["']?([^"'>\s;/]+)/i)
  if (metaMatch?.[1]) return metaMatch[1].toLowerCase()

  return "utf-8"
}

export function decodeHtmlBytes(bytes: Uint8Array, contentTypeHeader: string): string {
  const charset = detectCharset(contentTypeHeader, bytes)
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder("utf-8").decode(bytes)
  }
}

function concatChunks(chunks: Uint8Array[], totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function resolveUrl(relative: string, base: string): string {
  try {
    return new URL(relative, base).toString()
  } catch {
    return relative
  }
}

function minutesFromNow(minutes: number): Date {
  return new Date(Date.now() + minutes * 60 * 1000)
}

function hoursFromNow(hours: number): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000)
}

export function createLinkPreviewWorker(deps: WorkerDeps): JobHandler<LinkPreviewExtractJobData> {
  return async (job: Job<LinkPreviewExtractJobData>) => {
    const { workspaceId, messageId, streamId, contentJson, isEdit } = job.data

    log.info({ messageId, workspaceId, isEdit }, "Processing link previews for message")

    const pendingPreviews = isEdit
      ? await deps.linkPreviewService.replacePreviewsForMessage(workspaceId, messageId, contentJson)
      : await deps.linkPreviewService.extractAndCreatePending(workspaceId, messageId, contentJson)

    if (pendingPreviews.length === 0) {
      if (isEdit) {
        await deps.linkPreviewService.publishEmptyPreviews(workspaceId, streamId, messageId)
      }
      log.debug({ messageId, isEdit }, "No URLs found in message")
      return
    }

    const fetchResults = await Promise.allSettled(
      pendingPreviews.map(async (p) => {
        const existing = await deps.linkPreviewService.getPreviewById(workspaceId, p.id)
        if (!existing) {
          return { id: p.id, skipped: true }
        }
        if (isInAppLinkContentType(existing.contentType)) {
          return { id: p.id, skipped: true }
        }
        const isGitHubUrl = parseGitHubUrl(p.url) !== null
        const isLinearUrl = !isGitHubUrl && parseLinearUrl(p.url) !== null
        const isProviderUrl = isGitHubUrl || isLinearUrl
        const shouldAttemptProviderUpgrade = isProviderUrl && existing.previewType === null
        const shouldReclassifyVideo =
          !isProviderUrl &&
          existing.status === "completed" &&
          existing.contentType !== "video" &&
          detectVideoProvider(p.url) !== null

        if (isPreviewCacheFresh(existing) && !shouldAttemptProviderUpgrade && !shouldReclassifyVideo) {
          return { id: p.id, skipped: true }
        }

        let providerMetadata = null
        if (isGitHubUrl) {
          providerMetadata = await fetchGitHubPreview(workspaceId, p.url, deps.workspaceIntegrationService)
        } else if (isLinearUrl) {
          providerMetadata = await fetchLinearPreview(workspaceId, p.url, deps.workspaceIntegrationService)
        }

        if (isProviderUrl && existing.previewType && providerMetadata === null) {
          return { id: p.id, skipped: true }
        }
        if (shouldAttemptProviderUpgrade && providerMetadata === null && isPreviewCacheFresh(existing)) {
          return { id: p.id, skipped: true }
        }

        const metadata = providerMetadata ?? (await fetchGenericMetadata(p.url))

        if (metadata.status === "completed" && metadata.faviconUrl) {
          try {
            await deps.linkFaviconService.ensureForPage(workspaceId, p.url, metadata.faviconUrl)
          } catch (err) {
            log.warn({ err, host: linkFaviconHost(p.url) }, "Favicon cache refresh failed")
          }
        }

        return { id: p.id, metadata, skipped: false, overwrite: existing.status !== "pending" }
      })
    )

    const settled = fetchResults.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))

    await deps.linkPreviewService.completePreviewsAndPublish(workspaceId, streamId, messageId, settled, {
      forcePublish: isEdit,
    })

    log.info({ messageId, count: pendingPreviews.length }, "Link preview extraction complete")
  }
}

function isPreviewCacheFresh(preview: LinkPreview): boolean {
  if (!preview.expiresAt) {
    return preview.status === "completed"
  }
  return preview.expiresAt.getTime() > Date.now()
}
