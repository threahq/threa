import type { AttachmentRef } from "./attachment"

export interface SealedSourceItem {
  type?: string
  title: string
  url: string
  snippet?: string
}

export interface E2eSealedPayload {
  __e2ePayload: typeof E2E_PAYLOAD_VERSION
  contentMarkdown: string
  attachmentRefs: AttachmentRef[]
  sources?: SealedSourceItem[]
  draftContentJson?: unknown
}

export const E2E_PAYLOAD_VERSION = 1

export interface SealedPayloadExtras {
  attachmentRefs?: AttachmentRef[]
  sources?: SealedSourceItem[]
  draftContentJson?: unknown
}

export function serializeSealedPayload(contentMarkdown: string, extras?: SealedPayloadExtras): string {
  const attachmentRefs = extras?.attachmentRefs
  const sources = extras?.sources
  const draftContentJson = extras?.draftContentJson
  const hasRefs = attachmentRefs !== undefined && attachmentRefs.length > 0
  const hasSources = sources !== undefined && sources.length > 0
  const hasDraftBody = draftContentJson !== undefined && draftContentJson !== null
  if (!hasRefs && !hasSources && !hasDraftBody) return contentMarkdown
  return JSON.stringify({
    __e2ePayload: E2E_PAYLOAD_VERSION,
    contentMarkdown,
    attachmentRefs: attachmentRefs ?? [],
    ...(hasSources ? { sources } : {}),
    ...(hasDraftBody ? { draftContentJson } : {}),
  } satisfies E2eSealedPayload)
}

export interface ParsedSealedPayload {
  contentMarkdown: string
  attachmentRefs: AttachmentRef[]
  sources: SealedSourceItem[]
  draftContentJson: unknown | null
}

export function isAttachmentRef(value: unknown): value is AttachmentRef {
  if (typeof value !== "object" || value === null) return false
  const r = value as Record<string, unknown>
  return (
    typeof r.attachmentId === "string" &&
    typeof r.key === "string" &&
    typeof r.iv === "string" &&
    typeof r.filename === "string" &&
    typeof r.mimeType === "string" &&
    typeof r.sizeBytes === "number"
  )
}

export function isSealedSourceItem(value: unknown): value is SealedSourceItem {
  if (typeof value !== "object" || value === null) return false
  const s = value as Record<string, unknown>
  return (
    typeof s.title === "string" &&
    typeof s.url === "string" &&
    (s.type === undefined || typeof s.type === "string") &&
    (s.snippet === undefined || typeof s.snippet === "string")
  )
}

export function isDocLike(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false
  const v = value as Record<string, unknown>
  return v.type === "doc" && Array.isArray(v.content)
}

export function parseSealedPayload(raw: string): ParsedSealedPayload {
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as Partial<E2eSealedPayload>
      if (parsed.__e2ePayload === E2E_PAYLOAD_VERSION && typeof parsed.contentMarkdown === "string") {
        const attachmentRefs = Array.isArray(parsed.attachmentRefs) ? parsed.attachmentRefs.filter(isAttachmentRef) : []
        const sources = Array.isArray(parsed.sources) ? parsed.sources.filter(isSealedSourceItem) : []
        const draftContentJson = isDocLike(parsed.draftContentJson) ? parsed.draftContentJson : null
        return { contentMarkdown: parsed.contentMarkdown, attachmentRefs, sources, draftContentJson }
      }
    } catch {}
  }
  return { contentMarkdown: raw, attachmentRefs: [], sources: [], draftContentJson: null }
}
