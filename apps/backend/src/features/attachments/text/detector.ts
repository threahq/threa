import type { TextFormat } from "@threahq/types"
import { BINARY_DETECTION, EXTENSION_FORMAT_MAP, getFileExtension } from "./config"

export function isBinaryFile(buffer: Buffer): boolean {
  const checkLength = Math.min(buffer.length, BINARY_DETECTION.checkSize)

  if (checkLength === 0) {
    return false
  }

  let nullByteCount = 0

  for (let i = 0; i < checkLength; i++) {
    const byte = buffer[i]
    if (byte === 0) {
      nullByteCount++
    }
  }

  if (nullByteCount / checkLength > BINARY_DETECTION.nullByteThreshold) {
    return true
  }

  try {
    const text = buffer.slice(0, checkLength).toString("utf-8")
    const replacementCount = (text.match(/\uFFFD/g) || []).length
    if (replacementCount / text.length > 0.01) {
      return true
    }
  } catch {
    return true
  }

  return false
}

export function normalizeEncoding(buffer: Buffer): { text: string; encoding: string } {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return { text: buffer.slice(3).toString("utf-8"), encoding: "utf-8-bom" }
  }

  if (buffer.length >= 2) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) {
      return { text: buffer.slice(2).toString("utf16le"), encoding: "utf-16le" }
    }
    if (buffer[0] === 0xfe && buffer[1] === 0xff) {
      const swapped = Buffer.alloc(buffer.length - 2)
      for (let i = 2; i < buffer.length - 1; i += 2) {
        swapped[i - 2] = buffer[i + 1]
        swapped[i - 1] = buffer[i]
      }
      return { text: swapped.toString("utf16le"), encoding: "utf-16be" }
    }
  }

  return { text: buffer.toString("utf-8"), encoding: "utf-8" }
}

export function inferFormat(filename: string, content: string): TextFormat {
  const ext = getFileExtension(filename.toLowerCase())

  if (ext && EXTENSION_FORMAT_MAP[ext]) {
    return EXTENSION_FORMAT_MAP[ext]
  }

  const trimmedContent = content.trim()

  if (
    (trimmedContent.startsWith("{") && trimmedContent.includes(":")) ||
    (trimmedContent.startsWith("[") && (trimmedContent.includes("{") || trimmedContent.includes('"')))
  ) {
    try {
      JSON.parse(trimmedContent.slice(0, 1000))
      return "json"
    } catch {}
  }

  if (trimmedContent.startsWith("---") || /^[a-zA-Z_][a-zA-Z0-9_]*:\s/m.test(trimmedContent)) {
    const yamlLikeLines = trimmedContent.split("\n").filter((line) => /^[a-zA-Z_][a-zA-Z0-9_]*:\s/.test(line))
    if (yamlLikeLines.length >= 2) {
      return "yaml"
    }
  }

  const lines = trimmedContent.split("\n").slice(0, 5)
  if (lines.length >= 2) {
    const columnCounts = lines.map((line) => line.split(",").length)
    const allSame = columnCounts.every((count) => count === columnCounts[0] && count >= 2)
    if (allSame) {
      return "csv"
    }
  }

  if (
    /^#{1,6}\s/.test(trimmedContent) ||
    /^\*\*.*\*\*/.test(trimmedContent) ||
    /^\[.*\]\(.*\)/.test(trimmedContent) ||
    /^```/.test(trimmedContent)
  ) {
    return "markdown"
  }

  return "plain"
}
