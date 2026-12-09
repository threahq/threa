import { join } from "node:path"

const UNSAFE_SEGMENT_CHARS = /[\\/:*?"<>|]/g
const MAX_SEGMENT_BYTES = 180
const MAX_EXTENSION_BYTES = 16
const encoder = new TextEncoder()

function byteLength(value: string): number {
  return encoder.encode(value).length
}

function truncateToBytes(value: string, maxBytes: number): string {
  if (byteLength(value) <= maxBytes) return value
  let out = ""
  let bytes = 0
  for (const char of value) {
    const size = byteLength(char)
    if (bytes + size > maxBytes) break
    out += char
    bytes += size
  }
  return out
}

function clean(value: string): string {
  return value.replace(UNSAFE_SEGMENT_CHARS, "_").replace(/^\.+$/, "_")
}

function safeSegment(value: string, fallback: string): string {
  return truncateToBytes(clean(value), MAX_SEGMENT_BYTES) || fallback
}

/** Strips path separators and Windows-hostile characters; an over-long name loses stem, never extension, since the mime type is read off the suffix. */
export function safeAttachmentFilename(filename: string): string {
  const cleaned = clean(filename)
  const dot = cleaned.lastIndexOf(".")
  const extension = dot > 0 ? cleaned.slice(dot) : ""
  if (!extension || byteLength(extension) > MAX_EXTENSION_BYTES) {
    return truncateToBytes(cleaned, MAX_SEGMENT_BYTES) || "attachment"
  }
  const stem = truncateToBytes(cleaned.slice(0, dot), MAX_SEGMENT_BYTES - byteLength(extension))
  return `${stem}${extension}`
}

/** `<dir>/<attachmentId>/<safe filename>`: filenames are not unique, and the leaf keeps the original name so a re-upload round-trips it. */
export function attachmentLocalPath(dir: string, attachmentId: string, filename: string): string {
  return join(dir, safeSegment(attachmentId, "attachment"), safeAttachmentFilename(filename))
}
