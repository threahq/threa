import { ATTACHMENT_PROCESSING_MAX_BYTES } from "@threahq/types"

interface AttachmentTypeShape {
  mimeType: string
  filename: string
}

export function isImageAttachment(a: AttachmentTypeShape): boolean {
  return a.mimeType.split(";")[0].trim().toLowerCase().startsWith("image/")
}

export function isWithinProcessingCeiling(sizeBytes: number | null | undefined): boolean {
  return sizeBytes == null || sizeBytes <= ATTACHMENT_PROCESSING_MAX_BYTES
}

export function isRenderableImageAttachment(a: AttachmentTypeShape & { sizeBytes: number | null }): boolean {
  return isImageAttachment(a) && isWithinProcessingCeiling(a.sizeBytes)
}

const VIDEO_EXTENSIONS = /\.(mp4|m4v|mov|webm|mkv|avi|ogv|mpe?g|3gp|wmv|flv)$/i

export function isVideoAttachment(a: AttachmentTypeShape): boolean {
  const mime = a.mimeType.split(";")[0].trim().toLowerCase()
  if (mime === "video/mp2t") return false
  if (mime.startsWith("video/")) return true
  return VIDEO_EXTENSIONS.test(a.filename)
}

export function isMarkdownAttachment(a: AttachmentTypeShape): boolean {
  if (a.mimeType.startsWith("text/markdown") || a.mimeType === "text/x-markdown") return true
  return /\.(md|mdx|markdown)$/i.test(a.filename)
}

export function isHtmlAttachment(a: AttachmentTypeShape): boolean {
  if (a.mimeType === "text/html" || a.mimeType === "application/xhtml+xml") return true
  return /\.x?html?$/i.test(a.filename)
}

export function isPdfAttachment(a: AttachmentTypeShape): boolean {
  if (a.mimeType === "application/pdf" || a.mimeType === "application/x-pdf") return true
  return /\.pdf$/i.test(a.filename)
}

const TEXT_APPLICATION_MIMES = new Set([
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/x-sh",
  "application/javascript",
  "application/typescript",
  "application/x-typescript",
  "application/sql",
  "application/toml",
])

const TEXT_PREVIEW_EXTENSIONS =
  /\.(txt|text|log|csv|tsv|json|jsonc|ndjson|ya?ml|toml|ini|cfg|conf|env|xml|sql|sh|bash|zsh|fish|ps1|bat|py|rb|go|rs|java|kt|kts|c|h|cpp|cc|cxx|hpp|hh|cs|js|jsx|mjs|cjs|ts|tsx|css|scss|sass|less|php|pl|pm|lua|r|swift|dart|scala|clj|cljs|ex|exs|erl|hs|ml|vue|svelte|astro|graphql|gql|proto|gradle|properties|diff|patch)$/i

export function isTextPreviewableAttachment(a: AttachmentTypeShape): boolean {
  if (isMarkdownAttachment(a) || isHtmlAttachment(a) || isPdfAttachment(a)) return false
  const mime = a.mimeType.split(";")[0].trim().toLowerCase()
  if (mime.startsWith("text/")) return true
  if (TEXT_APPLICATION_MIMES.has(mime)) return true
  return TEXT_PREVIEW_EXTENSIONS.test(a.filename)
}

export const TEXT_PREVIEW_MAX_BYTES = 20 * 1024 * 1024

export const MARKDOWN_RENDER_MAX_BYTES = 128 * 1024

export const HTML_RENDER_MAX_BYTES = 1024 * 1024

export type DocumentViewer = "pdf" | "markdown" | "html" | "text"

export function documentViewer(a: AttachmentTypeShape & { sizeBytes: number | null }): DocumentViewer | null {
  const within = (cap: number) => a.sizeBytes == null || a.sizeBytes <= cap
  if (isPdfAttachment(a)) return isWithinProcessingCeiling(a.sizeBytes) ? "pdf" : null
  const markdown = isMarkdownAttachment(a)
  const html = isHtmlAttachment(a)
  if (markdown && within(MARKDOWN_RENDER_MAX_BYTES)) return "markdown"
  if (html && within(HTML_RENDER_MAX_BYTES)) return "html"
  return (markdown || html || isTextPreviewableAttachment(a)) && within(TEXT_PREVIEW_MAX_BYTES) ? "text" : null
}
