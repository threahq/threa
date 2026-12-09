import { WORD_MAGIC_BYTES } from "./config"

export type WordFormat = "docx" | "doc"

export function detectWordFormat(buffer: Buffer): WordFormat | null {
  if (buffer.length < 4) {
    return null
  }

  if (matchesMagicBytes(buffer, WORD_MAGIC_BYTES.docx)) {
    return "docx"
  }

  if (matchesMagicBytes(buffer, WORD_MAGIC_BYTES.doc)) {
    return "doc"
  }

  return null
}

function matchesMagicBytes(buffer: Buffer, magicBytes: readonly number[]): boolean {
  for (let i = 0; i < magicBytes.length; i++) {
    if (buffer[i] !== magicBytes[i]) {
      return false
    }
  }
  return true
}

export function validateWordFormat(buffer: Buffer): WordFormat {
  const format = detectWordFormat(buffer)
  if (!format) {
    throw new Error("Invalid Word document: unrecognized file format")
  }
  return format
}
