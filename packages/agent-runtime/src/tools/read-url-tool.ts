import type { ModelMessage } from "ai"
import { z } from "zod"
import { NodeHtmlMarkdown } from "node-html-markdown"
import { AgentStepTypes, AgentToolNames, TOOL_CATEGORIES_BY_NAME } from "@threahq/types"
import { logger } from "../logger"
import { defineAgentTool, type AgentTool, type AgentToolResult } from "../runtime/agent-tool"
import { composeAbortSignal } from "../research/research-support"
import { MAX_SINGLE_MESSAGE_CHARS } from "../runtime/truncation"
import { protectToolOutputText } from "../runtime/tool-trust-boundary"
import { fetchWithRedirectValidation, readTextUpTo, staticInternalHostReason } from "../url-guard"
import { applySelect, describeShape, structuralPreview } from "./json-inspect"
import type { PageBrowser } from "./page-browser"

export const READ_URL_MAX_CHARS = 8192

const ReadUrlSchema = z.object({
  url: z.string().url().max(READ_URL_MAX_CHARS).describe("The URL of the web page or JSON resource to read"),
  select: z
    .string()
    .optional()
    .describe(
      "Optional path to extract from a JSON response, e.g. '.data.items[0:20]', '.results[3].name', or '.users[*].email'. " +
        "Use this to drill into a specific part after an initial read reports that the JSON is large."
    ),
  part: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "Which part of a long page to return, counting from 1. The first read of a long page says how many `parts` it has."
    ),
})

export type ReadUrlInput = z.infer<typeof ReadUrlSchema>

export type ReadUrlVia = "markdown" | "alternate" | "llms.txt" | "html" | "text" | "browser"

export interface ReadUrlResult {
  url: string
  title: string
  content: string
  via: ReadUrlVia
  images?: string[]
}

interface PartedPage {
  page: ReadUrlResult
  partEnds: number[]
}

const MAX_JSON_INLINE_CHARS = 50000
const PART_TARGET_CHARS = 40000
const LINE_BREAK_SEARCH_DIVISOR = 5
const PART_SHRINK_MARGIN_CHARS = 100
const LONGEST_BANNER_VERDICTS = ["suspect", "unjudged"] as const
const MAX_CACHED_PAGES = 4
const FETCH_TIMEOUT_MS = 30000
const MARKDOWN_COPY_TIMEOUT_MS = 3000
const MAX_MARKDOWN_COPY_BYTES = 1024 * 1024
const BROWSER_TIMEOUT_MS = 20000
const THIN_PAGE_CHARS = 300
const BROWSER_RETRY_STATUSES = new Set([429, 503])

const PAGE_ACCEPT =
  "text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.9, application/json;q=0.9, text/plain;q=0.8, */*;q=0.5"
const MARKDOWN_ACCEPT = "text/markdown, text/plain;q=0.9"
const MARKDOWN_TYPE = /^text\/(x-)?markdown/
const MAX_LLMS_TXT_CANDIDATES = 3

const SUPPORTED_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"]
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_IMAGE_URLS = 20

export interface CreateReadUrlToolParams {
  supportsVision?: boolean
  pageBrowser?: PageBrowser
  urlNeedsReview?: (url: string, messages: ModelMessage[]) => boolean
}

const nhm = new NodeHtmlMarkdown()

function fetchPage(url: string, signal: AbortSignal, accept: string) {
  return fetchWithRedirectValidation(url, { signal, accept, component: "Agent Reader" })
}

export function createReadUrlTool(params: CreateReadUrlToolParams = {}) {
  const { supportsVision = false, pageBrowser, urlNeedsReview } = params
  const longPages = new Map<string, PartedPage>()

  const respond = (page: ReadUrlResult, part: number): AgentToolResult => {
    const parted = splitIntoParts(page)
    if (parted.partEnds.length > 1) {
      longPages.set(page.url, parted)
      if (longPages.size > MAX_CACHED_PAGES) longPages.delete(longPages.keys().next().value!)
    }
    return partOutput(parted, part)
  }

  const imageDescription = supportsVision
    ? " If the URL points directly at an image (PNG, JPEG, GIF, or WebP), the image itself is returned for you to view. " +
      "When reading an HTML page, any images it embeds are listed under `images` as URLs you can read_url to view."
    : ""
  const imagePromptLine = supportsVision
    ? "\n- To look at an image: pass an image URL directly (the image comes back for you to view), or read an HTML page and then read_url one of the image URLs listed under `images`"
    : ""

  return defineAgentTool({
    name: "read_url",
    description:
      "Fetch and read the content of a web page or JSON resource. Use this after web_search when you need more detail than the snippet provides, or when the user shares a specific URL to analyze. " +
      "HTML pages are returned as markdown. JSON is returned in full when small; when large, you instead get the data's `shape` (a schema sketch), a sampled `preview`, and a `hint` — then call again with `select` (e.g. '.data.items[0:20]') to drill into a specific part." +
      " Long pages come back in parts: the output carries `part`, `parts` and `totalChars`. " +
      "Read the rest by calling read_url again with `part: 2`, `part: 3` and so on; those calls can go out together. " +
      "Only say you read a whole page when you read every part. Otherwise say which parts you read." +
      imageDescription,
    categories: TOOL_CATEGORIES_BY_NAME[AgentToolNames.READ_URL],
    promptBlock: `## Reading URLs

You have a \`read_url\` tool to fetch and read the content of a web page or JSON resource.

When to use read_url:
- After web_search when you need more detail than the snippet provides
- When the user shares a specific URL they want you to analyze
- To verify information or get complete context from a source
- To read JSON APIs: small responses come back in full. For large ones you get the data's \`shape\` (a schema sketch), a sampled \`preview\`, and a \`hint\` — then call read_url again with a \`select\` path (e.g. \`.data.items[0:20]\`, \`.results[3].name\`, \`.users[*].email\`) to drill into the part you need.
- Long pages come back in parts: the output carries \`part\`, \`parts\` and \`totalChars\`. Read the rest by calling read_url again with \`part: 2\`, \`part: 3\` and so on; those calls can go out together. Only say you read a whole page when you read every part. Otherwise say which parts you read.${imagePromptLine}`,
    inputSchema: ReadUrlSchema,
    guardianConcern: urlNeedsReview
      ? async (input, { messages }) => {
          if ((input.part ?? 1) > 1 && longPages.has(input.url)) return null
          return urlNeedsReview(input.url, messages) ? "fetch_egress" : null
        }
      : undefined,

    execute: async (input, { signal }): Promise<AgentToolResult> => {
      const part = input.part ?? 1
      const cached = part > 1 ? longPages.get(input.url) : undefined
      if (cached) return partOutput(cached, part)
      longPages.delete(input.url)

      const { signal: fetchSignal, cleanup } = composeAbortSignal({
        parent: signal,
        timeoutMs: FETCH_TIMEOUT_MS,
        timeoutReason: "read_url timeout",
      })

      try {
        const result = await fetchPage(input.url, fetchSignal, PAGE_ACCEPT)

        if ("error" in result) {
          logger.warn({ url: input.url, error: result.error, blocked: result.refusal !== null }, "Fetch failed")
          return { output: JSON.stringify({ error: result.error, url: input.url }) }
        }

        const { response, url: pageUrl } = result

        if (!response.ok) {
          logger.warn({ url: input.url, status: response.status }, "Failed to fetch URL")
          const failure = `Failed to fetch URL: ${response.status} ${response.statusText}`
          if (pageBrowser && BROWSER_RETRY_STATUSES.has(response.status)) {
            const seen = await readInBrowser(pageBrowser, input.url, signal, failure)
            if ("error" in seen) return { output: JSON.stringify({ error: seen.error, url: input.url }) }
            return respond(seen, part)
          }
          return { output: JSON.stringify({ error: failure, url: input.url }) }
        }

        const contentType = (response.headers.get("content-type") || "").toLowerCase()
        const isHtml = contentType.includes("text/html")
        const isPlain = contentType.includes("text/plain")
        const isMarkdown = MARKDOWN_TYPE.test(contentType)
        const isImage = contentType.startsWith("image/")
        const declaresJson = /\bjson\b/.test(contentType) || contentType.includes("+json")

        if (isImage) {
          return await readImageContent(response, input.url, contentType, supportsVision)
        }

        if (!isHtml && !isPlain && !isMarkdown && !declaresJson) {
          return {
            output: JSON.stringify({
              error: `Unsupported content type: ${contentType}. Only HTML, markdown, plain text, and JSON are supported.`,
              url: input.url,
            }),
          }
        }

        const body = await response.text()

        const json = tryParseJson(body, { declaresJson, hasSelect: input.select !== undefined, isPlain })
        if ("error" in json) {
          return {
            output: JSON.stringify({
              error: json.error,
              url: input.url,
              ...(input.select !== undefined ? { select: input.select } : {}),
            }),
          }
        }
        if (json.matched) {
          if (part > 1) {
            return {
              output: JSON.stringify({
                error: "part only pages through text pages. Use select to read part of a JSON response.",
                url: input.url,
              }),
            }
          }
          return buildJsonOutput(input.url, input.select, json.value)
        }

        if (isMarkdown) {
          return respond({ url: input.url, title: markdownTitle(body), content: body, via: "markdown" }, part)
        }
        if (!isHtml) {
          return respond({ url: input.url, title: extractTitle(body), content: body, via: "text" }, part)
        }

        const page = await readHtmlPage(body, { pageUrl, requestedUrl: input.url, fetchSignal, signal, pageBrowser })
        if (supportsVision) {
          const images = extractImageUrls(body, input.url)
          if (images.length > 0) page.images = images
        }
        return respond(page, part)
      } catch (error) {
        if (signal?.aborted) {
          logger.info({ url: input.url }, "URL read stopped by user")
          return { output: JSON.stringify({ stopped: true, url: input.url }) }
        }
        if (
          fetchSignal.aborted ||
          (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError"))
        ) {
          logger.warn({ url: input.url }, "URL fetch timed out")
          return {
            output: JSON.stringify({ error: `Request timed out after ${FETCH_TIMEOUT_MS / 1000}s`, url: input.url }),
          }
        }

        logger.error({ error, url: input.url }, "Failed to read URL")
        return {
          output: JSON.stringify({
            error: `Failed to read URL: ${error instanceof Error ? error.message : "Unknown error"}`,
            url: input.url,
          }),
        }
      } finally {
        cleanup()
      }
    },

    trace: {
      stepType: AgentStepTypes.VISIT_PAGE,
      formatContent: (input, result) => {
        try {
          const parsed = JSON.parse(result.output)
          const paging =
            typeof parsed.totalChars === "number"
              ? { part: parsed.part, parts: parsed.parts, totalChars: parsed.totalChars }
              : {}
          const title = parsed.title && parsed.title !== "Untitled" ? { title: parsed.title } : {}
          return JSON.stringify({ url: input.url, ...title, ...paging })
        } catch {}
        return JSON.stringify({ url: input.url })
      },
      extractSources: (input, result) => {
        try {
          const parsed = JSON.parse(result.output)
          if (parsed.title && parsed.title !== "Untitled") {
            return [{ type: "web" as const, title: parsed.title, url: input.url, domain: new URL(input.url).hostname }]
          }
        } catch {}
        return []
      },
    },
  })
}

export function createWebPageOpener(readUrl: AgentTool): (url: string, signal: AbortSignal) => Promise<string | null> {
  return async (url, signal) => {
    const { output } = await readUrl.config.execute({ url }, { toolCallId: `open:${url}`, signal })
    const read = JSON.parse(output) as Partial<ReadUrlResult>
    return typeof read.content === "string" && read.content ? read.content : null
  }
}

function pageMeta(page: ReadUrlResult) {
  return { url: page.url, title: page.title, via: page.via, ...(page.images ? { images: page.images } : {}) }
}

function wrappedOutputChars(output: string): number {
  return Math.max(
    ...LONGEST_BANNER_VERDICTS.map((injectionScreen) => protectToolOutputText(output, { injectionScreen }).length)
  )
}

function wrappedJsonChars(output: unknown): number {
  return wrappedOutputChars(JSON.stringify(output))
}

function splitIntoParts(page: ReadUrlResult): PartedPage {
  const text = page.content
  const totalChars = text.length
  if (totalChars <= PART_TARGET_CHARS && wrappedJsonChars(page) <= MAX_SINGLE_MESSAGE_CHARS) {
    return { page, partEnds: [totalChars] }
  }

  const worstCasePartNumber = Math.max(1, totalChars)
  const envelope = { ...pageMeta(page), totalChars, part: worstCasePartNumber, parts: worstCasePartNumber }
  const partEnds: number[] = []
  let start = 0
  while (start < totalChars) {
    start = fitPartEnd(text, start, envelope)
    partEnds.push(start)
  }
  return { page, partEnds }
}

function fitPartEnd(text: string, start: number, envelope: object): number {
  let size = PART_TARGET_CHARS
  for (;;) {
    const end = partEndNear(text, start, size)
    const outputChars = wrappedJsonChars({ ...envelope, content: text.slice(start, end) })
    if (outputChars <= MAX_SINGLE_MESSAGE_CHARS || size <= 1) return end
    size = Math.max(1, Math.floor((size * MAX_SINGLE_MESSAGE_CHARS) / outputChars) - PART_SHRINK_MARGIN_CHARS)
  }
}

function partEndNear(text: string, start: number, size: number): number {
  const end = Math.min(start + size, text.length)
  if (end === text.length) return end
  const lineBreak = text.lastIndexOf("\n", end - 1)
  if (lineBreak >= end - Math.floor(size / LINE_BREAK_SEARCH_DIVISOR)) return lineBreak + 1
  if (end > start + 1 && isHighSurrogate(text.charCodeAt(end - 1))) return end - 1
  return end
}

function partOutput({ page, partEnds }: PartedPage, part: number): AgentToolResult {
  const totalChars = page.content.length
  const parts = partEnds.length
  if (part > parts) {
    return {
      output: JSON.stringify({
        error: `part ${part} is past the last part of the page (${parts} parts, ${totalChars} characters).`,
        url: page.url,
        parts,
        totalChars,
      }),
    }
  }
  const sources =
    page.title && page.title !== "Untitled"
      ? [{ title: page.title, url: page.url, domain: new URL(page.url).hostname }]
      : undefined
  if (parts === 1) {
    logger.debug({ url: page.url, via: page.via, contentLength: totalChars }, "URL read completed")
    return { output: JSON.stringify(page), sources }
  }
  const start = part === 1 ? 0 : partEnds[part - 2]!
  const end = partEnds[part - 1]!
  logger.debug({ url: page.url, via: page.via, part, parts, totalChars }, "URL part read completed")
  return {
    output: JSON.stringify({ ...pageMeta(page), totalChars, part, parts, content: page.content.slice(start, end) }),
    sources,
  }
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

async function readHtmlPage(
  html: string,
  opts: {
    pageUrl: string
    requestedUrl: string
    fetchSignal: AbortSignal
    signal: AbortSignal | undefined
    pageBrowser: PageBrowser | undefined
  }
): Promise<ReadUrlResult> {
  const title = extractTitle(html)
  const copy = await findMarkdownCopy(html, opts.pageUrl, opts.fetchSignal)
  if (copy) {
    const copyTitle = title === "Untitled" ? markdownTitle(copy.content) : title
    return { url: opts.requestedUrl, title: copyTitle, content: copy.content, via: copy.via }
  }

  const content = nhm.translate(html)
  const textLength = content.trim().length
  if (opts.pageBrowser && textLength < THIN_PAGE_CHARS) {
    const seen = await readInBrowser(
      opts.pageBrowser,
      opts.requestedUrl,
      opts.signal,
      `only ${textLength} characters of text without its scripts`
    )
    if (!("error" in seen)) return title === "Untitled" ? seen : { ...seen, title }
  }
  return { url: opts.requestedUrl, title, content, via: "html" }
}

async function findMarkdownCopy(
  html: string,
  pageUrl: string,
  signal: AbortSignal
): Promise<{ content: string; via: "alternate" | "llms.txt" } | null> {
  const alternate = markdownAlternate(html, pageUrl)
  if (alternate) {
    const content = await readMarkdownCopy(alternate, signal)
    if (content) return { content, via: "alternate" }
  }
  const listed = await readLlmsTxtCopy(pageUrl, signal)
  return listed ? { content: listed, via: "llms.txt" } : null
}

async function readLlmsTxtCopy(pageUrl: string, signal: AbortSignal): Promise<string | null> {
  const page = new URL(pageUrl)
  const index = await readMarkdownCopy(`${page.origin}/llms.txt`, signal)
  if (!index) return null
  const path = barePath(page.pathname)
  if (!path) return index
  const matchesSuffix = path.lastIndexOf("/") > 0

  let tried = 0
  for (const match of index.matchAll(/\]\((\S+?)\)/g)) {
    let target: URL
    try {
      target = new URL(match[1]!, page.origin)
    } catch {
      continue
    }
    const candidate = barePath(target.pathname)
    if (candidate !== path && !(matchesSuffix && candidate.endsWith(path))) continue
    const copy = await readMarkdownCopy(target.href, signal)
    if (copy) return copy
    if (++tried >= MAX_LLMS_TXT_CANDIDATES) break
  }
  return null
}

function barePath(path: string): string {
  return path
    .replace(/\/index(\.html?|\.md)?$/i, "")
    .replace(/\.(md|html?)$/i, "")
    .replace(/\/+$/, "")
}

async function readMarkdownCopy(url: string, parent: AbortSignal): Promise<string | null> {
  const { signal, cleanup } = composeAbortSignal({
    parent,
    timeoutMs: MARKDOWN_COPY_TIMEOUT_MS,
    timeoutReason: "read_url markdown copy timeout",
  })
  try {
    const result = await fetchPage(url, signal, MARKDOWN_ACCEPT)
    if ("error" in result || !result.response.ok) return null
    const contentType = (result.response.headers.get("content-type") || "").toLowerCase()
    if (!MARKDOWN_TYPE.test(contentType) && !contentType.includes("text/plain")) return null
    const body = await readTextUpTo(result.response, MAX_MARKDOWN_COPY_BYTES)
    return body.trim() ? body : null
  } catch (error) {
    if (parent.aborted) throw error
    logger.debug({ url, error }, "Markdown copy unreadable")
    return null
  } finally {
    cleanup()
  }
}

function markdownAlternate(html: string, baseUrl: string): string | null {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/rel=["']?alternate/i.test(tag) || !/type=["']?text\/(x-)?markdown/i.test(tag)) continue
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1]
    if (!href) continue
    try {
      return new URL(href.replace(/&amp;/g, "&"), baseUrl).href
    } catch {
      continue
    }
  }
  return null
}

function markdownTitle(markdown: string): string {
  const title = markdown.match(/^---\n[\s\S]*?^title:\s*(.+)$[\s\S]*?^---$/m)?.[1] ?? markdown.match(/^#\s+(.+)$/m)?.[1]
  return title?.trim().replace(/^["']|["']$/g, "") || "Untitled"
}

async function readInBrowser(
  pageBrowser: PageBrowser,
  url: string,
  parent: AbortSignal | undefined,
  failure: string
): Promise<ReadUrlResult | { error: string }> {
  const { signal, cleanup } = composeAbortSignal({
    parent,
    timeoutMs: BROWSER_TIMEOUT_MS,
    timeoutReason: "read_url browser timeout",
  })
  try {
    const content = await pageBrowser.read(url, signal)
    logger.info({ url, failure }, "Page read in a browser")
    return { url, title: markdownTitle(content), content, via: "browser" }
  } catch (error) {
    if (parent?.aborted) throw error
    let reason = error instanceof Error ? error.message : String(error)
    if (signal.aborted) reason = `timed out after ${BROWSER_TIMEOUT_MS / 1000}s`
    logger.warn({ url, failure, reason }, "Page unreadable in a browser too")
    return { error: `${failure}. Reading it in a browser failed too: ${reason}` }
  } finally {
    cleanup()
  }
}

function extractTitle(html: string): string {
  const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i)
  return titleMatch?.[1]?.trim() || "Untitled"
}

async function readImageContent(
  response: Response,
  url: string,
  contentType: string,
  supportsVision: boolean
): Promise<AgentToolResult> {
  const mimeType = contentType.split(";")[0].trim()

  if (!supportsVision) {
    return {
      output: JSON.stringify({
        error: `This URL is an image (${mimeType}); the current model cannot view images, so it cannot be read.`,
        url,
      }),
    }
  }

  if (!SUPPORTED_IMAGE_MIME_TYPES.includes(mimeType)) {
    return {
      output: JSON.stringify({
        error: `Unsupported image type: ${mimeType}. Supported image types are PNG, JPEG, GIF, and WebP.`,
        url,
      }),
    }
  }

  const declaredLength = Number(response.headers.get("content-length"))
  if (Number.isFinite(declaredLength) && declaredLength > MAX_IMAGE_BYTES) {
    return {
      output: JSON.stringify({
        error: `Image is too large (${declaredLength} bytes; max ${MAX_IMAGE_BYTES}).`,
        url,
      }),
    }
  }

  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_IMAGE_BYTES) {
    return {
      output: JSON.stringify({
        error: `Image is too large (${bytes.length} bytes; max ${MAX_IMAGE_BYTES}).`,
        url,
      }),
    }
  }

  const dataUrl = `data:${mimeType};base64,${bytes.toString("base64")}`
  logger.debug({ url, mimeType, byteSize: bytes.length }, "Image read for vision analysis")

  const title = new URL(url).pathname.split("/").pop() || url

  return {
    output: JSON.stringify({ url, kind: "image", mimeType, byteSize: bytes.length }),
    multimodal: [{ type: "image", url: dataUrl }],
    sources: [{ type: "web", title, url }],
  }
}

function extractImageUrls(html: string, baseUrl: string): string[] {
  const urls: string[] = []
  const seen = new Set<string>()
  const re = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html)) !== null) {
    const raw = (match[1] ?? match[2])?.trim()
    if (!raw || raw.startsWith("data:")) continue
    let parsed: URL
    try {
      parsed = new URL(raw, baseUrl)
    } catch {
      continue
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue
    if (staticInternalHostReason(parsed.hostname)) continue
    const resolved = parsed.toString()
    if (seen.has(resolved)) continue
    seen.add(resolved)
    urls.push(resolved)
    if (urls.length >= MAX_IMAGE_URLS) break
  }
  return urls
}

type ParseJsonResult = { matched: true; value: unknown } | { matched: false } | { error: string }

function tryParseJson(
  body: string,
  opts: { declaresJson: boolean; hasSelect: boolean; isPlain: boolean }
): ParseJsonResult {
  const wantsJson = opts.declaresJson || opts.hasSelect

  if (!wantsJson) {
    if (opts.isPlain) {
      const trimmed = body.trim()
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          return { matched: true, value: JSON.parse(body) }
        } catch {
          return { matched: false }
        }
      }
    }
    return { matched: false }
  }

  try {
    return { matched: true, value: JSON.parse(body) }
  } catch (err) {
    const reason = err instanceof Error ? err.message : "parse error"
    return {
      error: opts.declaresJson
        ? `Response declared a JSON content type but did not parse as JSON: ${reason}`
        : `A 'select' was provided but the response is not valid JSON: ${reason}`,
    }
  }
}

function buildJsonHint(value: unknown, select: string | undefined): string {
  const prefix = select !== undefined ? `Subtree at '${select}'.` : "This JSON response is large."
  const base = select ?? ""

  if (Array.isArray(value)) {
    return (
      `${prefix} It is an array of ${value.length} items. Call read_url again with select='${base}[0:20]' ` +
      `to read a page of items, or select='${base}[0]' for a single item. ` +
      `See 'shape' for the structure and 'preview' for sampled values.`
    )
  }

  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value)
    const list = keys.slice(0, 20).join(", ") + (keys.length > 20 ? ", …" : "")
    return (
      `${prefix} Top-level keys: ${list}. Call read_url again with select='${base}.<key>' to drill into one. ` +
      `See 'shape' for the structure and 'preview' for sampled values.`
    )
  }

  return `${prefix} See 'preview' for the value.`
}

function buildJsonOutput(url: string, select: string | undefined, parsed: unknown): AgentToolResult {
  let value: unknown = parsed

  if (select !== undefined) {
    const selected = applySelect(parsed, select)
    if ("error" in selected) {
      return { output: JSON.stringify({ error: selected.error, url, select }) }
    }
    value = selected.value
  }

  if (value === undefined) {
    return {
      output: JSON.stringify({
        error: "Selection resolved to no value.",
        url,
        ...(select !== undefined ? { select } : {}),
      }),
    }
  }

  const serialized = JSON.stringify(value)
  if (serialized.length <= MAX_JSON_INLINE_CHARS) {
    return {
      output: JSON.stringify({ url, kind: "json", ...(select !== undefined ? { select } : {}), content: value }),
    }
  }

  const byteSize = new TextEncoder().encode(serialized).length
  logger.debug({ url, byteSize, select }, "Large JSON summarized for read_url")

  return {
    output: JSON.stringify({
      url,
      kind: "json",
      truncated: true,
      byteSize,
      ...(select !== undefined ? { select } : {}),
      shape: describeShape(value),
      preview: structuralPreview(value),
      hint: buildJsonHint(value, select),
    }),
  }
}
