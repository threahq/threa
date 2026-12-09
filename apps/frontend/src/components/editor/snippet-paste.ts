export const SNIPPET_PASTE_BYTE_THRESHOLD = 4 * 1024 * 1024

export function shouldConvertPasteToSnippet(text: string): boolean {
  if (!text) return false
  return new Blob([text]).size >= SNIPPET_PASTE_BYTE_THRESHOLD
}

export type SnippetFormatKey = "text" | "json" | "xml" | "html" | "csv" | "markdown" | "yaml"

export interface SnippetFormat {
  key: SnippetFormatKey
  extension: string
  mimeType: string
  label: string
}

const SNIPPET_FORMATS: Record<SnippetFormatKey, SnippetFormat> = {
  text: { key: "text", extension: "txt", mimeType: "text/plain", label: "Plain text" },
  json: { key: "json", extension: "json", mimeType: "application/json", label: "JSON" },
  xml: { key: "xml", extension: "xml", mimeType: "application/xml", label: "XML" },
  html: { key: "html", extension: "html", mimeType: "text/html", label: "HTML" },
  csv: { key: "csv", extension: "csv", mimeType: "text/csv", label: "CSV" },
  markdown: { key: "markdown", extension: "md", mimeType: "text/markdown", label: "Markdown" },
  yaml: { key: "yaml", extension: "yaml", mimeType: "application/x-yaml", label: "YAML" },
}

export const SNIPPET_FORMAT_OPTIONS: readonly SnippetFormat[] = [
  SNIPPET_FORMATS.text,
  SNIPPET_FORMATS.json,
  SNIPPET_FORMATS.yaml,
  SNIPPET_FORMATS.xml,
  SNIPPET_FORMATS.html,
  SNIPPET_FORMATS.csv,
  SNIPPET_FORMATS.markdown,
]

export function snippetFormatByKey(key: string): SnippetFormat {
  return SNIPPET_FORMATS[key as SnippetFormatKey] ?? SNIPPET_FORMATS.text
}

const EXTENSION_TO_FORMAT: Record<string, SnippetFormat> = {
  txt: SNIPPET_FORMATS.text,
  json: SNIPPET_FORMATS.json,
  xml: SNIPPET_FORMATS.xml,
  html: SNIPPET_FORMATS.html,
  htm: SNIPPET_FORMATS.html,
  csv: SNIPPET_FORMATS.csv,
  md: SNIPPET_FORMATS.markdown,
  markdown: SNIPPET_FORMATS.markdown,
  yaml: SNIPPET_FORMATS.yaml,
  yml: SNIPPET_FORMATS.yaml,
}

function extensionOf(filename: string): string {
  const base = filename.trim().toLowerCase()
  const dot = base.lastIndexOf(".")
  if (dot <= 0 || dot === base.length - 1) return ""
  return base.slice(dot + 1)
}

export function snippetFormatForFilename(filename: string): SnippetFormat {
  return EXTENSION_TO_FORMAT[extensionOf(filename)] ?? SNIPPET_FORMATS.text
}

export function withSnippetFormatExtension(filename: string, format: SnippetFormat): string {
  const trimmed = filename.trim()
  const dot = trimmed.lastIndexOf(".")
  const hasExtension = dot > 0 && dot < trimmed.length - 1
  const base = (hasExtension ? trimmed.slice(0, dot) : trimmed).replace(/\.+$/, "") || "snippet"
  return `${base}.${format.extension}`
}

export function snippetMimeForFilename(filename: string): string {
  return snippetFormatForFilename(filename).mimeType
}

export function defaultSnippetFilename(index: number, extension: string = SNIPPET_FORMATS.text.extension): string {
  return `snippet-${index}.${extension}`
}

export const SNIPPET_FALLBACK_FILENAME = "snippet.txt"

export function detectSnippetFormat(text: string): SnippetFormat {
  const trimmed = text.trim()
  if (!trimmed) return SNIPPET_FORMATS.text
  if (looksLikeJson(trimmed)) return SNIPPET_FORMATS.json
  const markup = detectMarkup(trimmed)
  if (markup) return markup
  if (looksLikeCsv(text)) return SNIPPET_FORMATS.csv
  if (looksLikeMarkdown(text)) return SNIPPET_FORMATS.markdown
  if (looksLikeYaml(text)) return SNIPPET_FORMATS.yaml
  return SNIPPET_FORMATS.text
}

function looksLikeJson(trimmed: string): boolean {
  const first = trimmed[0]
  if (first !== "{" && first !== "[") return false
  try {
    const parsed = JSON.parse(trimmed)
    return typeof parsed === "object" && parsed !== null
  } catch {
    return false
  }
}

function detectMarkup(trimmed: string): SnippetFormat | null {
  if (trimmed[0] !== "<") return null
  const head = trimmed.slice(0, 100).toLowerCase()
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) return SNIPPET_FORMATS.html
  if (head.startsWith("<?xml")) return SNIPPET_FORMATS.xml
  const open = trimmed.match(/^<([a-zA-Z][\w:-]*)(?:\s[^>]*)?>/)
  if (open) {
    const tag = open[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    if (new RegExp(`</${tag}\\s*>`).test(trimmed)) return SNIPPET_FORMATS.xml
  }
  return null
}

function looksLikeCsv(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0)
  if (lines.length < 2) return false
  for (const delimiter of [",", "\t", ";"]) {
    const counts = lines.map((line) => line.split(delimiter).length - 1)
    if (counts[0] >= 1 && counts.every((count) => count === counts[0])) return true
  }
  return false
}

function looksLikeMarkdown(text: string): boolean {
  const lines = text.split(/\r?\n/)
  let hasHeading = false
  let hasFence = false
  let hasList = false
  for (const line of lines) {
    if (/^#{1,6}\s+\S/.test(line)) hasHeading = true
    else if (/^\s*(```|~~~)/.test(line)) hasFence = true
    else if (/^\s*([-*+]\s+\S|\d+\.\s+\S)/.test(line)) hasList = true
  }
  return Number(hasHeading) + Number(hasFence) + Number(hasList) >= 2
}

function looksLikeYaml(text: string): boolean {
  const lines = text.split(/\r?\n/)
  const content = lines.filter((line) => line.trim() && !line.trim().startsWith("#"))
  if (content.length < 2) return false
  const keyLike = content.filter((line) => /^[ \t]*[\w.-]+:(\s|$)/.test(line) || /^[ \t]*-\s+\S/.test(line))
  if (lines.some((line) => line.trim() === "---")) return keyLike.length >= 1
  return keyLike.length >= 3 && keyLike.length / content.length >= 0.8
}
