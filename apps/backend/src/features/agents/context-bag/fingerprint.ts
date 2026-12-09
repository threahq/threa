import { createHash } from "node:crypto"
import type { SummaryInput } from "./types"

export function fingerprintContent(contentMarkdown: string): string {
  return `sha256:${createHash("sha256").update(contentMarkdown).digest("hex")}`
}

export function fingerprintManifest(inputs: SummaryInput[]): string {
  const canonical = inputs.map((input) => ({
    m: input.messageId,
    c: input.contentFingerprint,
    e: input.editedAt,
    d: input.deleted,
  }))
  const json = JSON.stringify(canonical)
  return `sha256:${createHash("sha256").update(json).digest("hex")}`
}
