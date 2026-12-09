import { isEmptySlice, isRangeValid, normalizeRange, privateQuoteAttrs } from "@threahq/prosemirror"
import { MessageReferenceErrorCodes, type ContentRange, type JSONContent } from "@threahq/types"

import type { Querier } from "../../../db"
import { HttpError } from "../../../lib/errors"
import { resolveActorNames } from "../../agents"
import { MessageRepository, type Message } from "../repository"
import { MessageVersionRepository, messageVersionKey, type MessageVersionKey } from "../version-repository"

import { locateSnippetRange as findSnippetRange } from "./locate"
import { sliceReferenceContent } from "./slice"

const REFERENCE_NODE_TYPES = new Set(["quoteReply", "sharedMessage"])

interface ReferenceAttrs {
  messageId?: unknown
  streamId?: unknown
  authorName?: unknown
  authorId?: unknown
  actorType?: unknown
  snippet?: unknown
  version?: unknown
  range?: unknown
  private?: unknown
  blockId?: unknown
}

interface ReferenceNode {
  node: JSONContent
  attrs: ReferenceAttrs
  messageId: string
  isQuote: boolean
}

function keepBlockId<T extends object>(attrs: ReferenceAttrs, next: T): T & { blockId?: string } {
  return typeof attrs.blockId === "string" ? { ...next, blockId: attrs.blockId } : next
}

export interface ResolveMessageReferencesParams {
  workspaceId: string
  contentJson: JSONContent
  previousContentJson?: JSONContent
  targetStreamId?: string
  canReadSourceStream?: (streamId: string) => Promise<boolean>
  sendUnreadableReferencesPrivate?: boolean
}

export interface ResolveMessageReferencesResult {
  contentJson: JSONContent
  changed: boolean
}

function referenceError(code: string, message: string): HttpError {
  return new HttpError(message, { status: 400, code })
}

function collectReferenceNodes(root: JSONContent): ReferenceNode[] {
  const found: ReferenceNode[] = []
  const walk = (node: JSONContent): void => {
    if (node.type && REFERENCE_NODE_TYPES.has(node.type)) {
      const attrs = (node.attrs ?? {}) as ReferenceAttrs
      if (typeof attrs.messageId === "string" && attrs.messageId.length > 0) {
        found.push({ node, attrs, messageId: attrs.messageId, isQuote: node.type === "quoteReply" })
      }
    }
    for (const child of node.content ?? []) walk(child)
  }
  walk(root)
  return found
}

function readVersion(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw referenceError(MessageReferenceErrorCodes.VERSION_NOT_FOUND, "Referenced message version does not exist")
  }
  return raw
}

function readRange(raw: unknown): ContentRange | null {
  if (raw === null || raw === undefined) return null
  const candidate = raw as { from?: unknown; to?: unknown }
  if (typeof candidate.from !== "number" || typeof candidate.to !== "number") {
    throw referenceError(MessageReferenceErrorCodes.RANGE_INVALID, "Reference range is not a valid content range")
  }
  return { from: candidate.from, to: candidate.to }
}

function legacyQuoteKey(messageId: string, snippet: unknown): string {
  return `${messageId}\u0000${typeof snippet === "string" ? snippet : ""}`
}

function collectLegacyQuoteKeys(root: JSONContent | undefined): Set<string> {
  const keys = new Set<string>()
  if (!root) return keys
  for (const ref of collectReferenceNodes(root)) {
    if (ref.isQuote && (ref.attrs.version ?? null) === null) {
      keys.add(legacyQuoteKey(ref.messageId, ref.attrs.snippet))
    }
  }
  return keys
}

function collectPrivateQuotes(root: JSONContent | undefined): Map<string, JSONContent["attrs"]> {
  const found = new Map<string, JSONContent["attrs"]>()
  if (!root) return found
  for (const ref of collectReferenceNodes(root)) {
    if (ref.isQuote && ref.attrs.private === true) found.set(ref.messageId, ref.node.attrs)
  }
  return found
}

function sameRange(a: ContentRange | null, b: ContentRange | null): boolean {
  if (a === null || b === null) return a === b
  return a.from === b.from && a.to === b.to
}

function locateSnippetRange(pinnedDoc: JSONContent, snippet: unknown): ContentRange | null {
  const located = findSnippetRange(pinnedDoc, snippet)
  if (!located) {
    throw referenceError(MessageReferenceErrorCodes.RANGE_NOT_FOUND, "Quoted text is not in the referenced message")
  }
  return located.range
}

function validateRange(pinnedDoc: JSONContent, raw: ContentRange): ContentRange | null {
  if (!isRangeValid(pinnedDoc, raw)) {
    throw referenceError(MessageReferenceErrorCodes.RANGE_INVALID, "Reference range is outside the referenced message")
  }
  const normalized = normalizeRange(pinnedDoc, raw)
  if (normalized && isEmptySlice(sliceReferenceContent(pinnedDoc, normalized).contentJson)) {
    throw referenceError(MessageReferenceErrorCodes.RANGE_INVALID, "Reference range covers no content")
  }
  return normalized
}

export async function resolveMessageReferences(
  db: Querier,
  params: ResolveMessageReferencesParams
): Promise<ResolveMessageReferencesResult> {
  const scanned = collectReferenceNodes(params.contentJson)
  if (scanned.length === 0) return { contentJson: params.contentJson, changed: false }

  const contentJson = structuredClone(params.contentJson)
  const references = collectReferenceNodes(contentJson)
  const legacyKeys = collectLegacyQuoteKeys(params.previousContentJson)
  const previousPrivateQuotes = collectPrivateQuotes(params.previousContentJson)

  let changed = false
  const settled = new Set<ReferenceNode>()
  for (const ref of references) {
    const previous = ref.isQuote && ref.attrs.private === true ? previousPrivateQuotes.get(ref.messageId) : undefined
    if (!previous) continue
    settled.add(ref)
    const restored = keepBlockId(ref.attrs, structuredClone(previous))
    if (JSON.stringify(ref.attrs) !== JSON.stringify(restored)) {
      ref.node.attrs = restored
      changed = true
    }
  }

  const sourcesById = await MessageRepository.findByIds(db, params.workspaceId, [
    ...new Set(references.map((ref) => ref.messageId)),
  ])

  const unreadable = new Set<ReferenceNode>()
  if (params.canReadSourceStream) {
    const readable = new Map<string, boolean>()
    for (const ref of references) {
      if (settled.has(ref)) continue
      const source = sourcesById.get(ref.messageId)
      if (!source || source.streamId === params.targetStreamId) continue
      let allowed = readable.get(source.streamId)
      if (allowed === undefined) {
        allowed = await params.canReadSourceStream(source.streamId)
        readable.set(source.streamId, allowed)
      }
      if (allowed) continue
      if (!params.sendUnreadableReferencesPrivate) {
        throw referenceError(MessageReferenceErrorCodes.SOURCE_NOT_FOUND, "Referenced message not found")
      }
      unreadable.add(ref)
      if (ref.isQuote) {
        ref.node.attrs = keepBlockId(ref.attrs, privateQuoteAttrs({ streamId: source.streamId, messageId: source.id }))
      } else {
        const { messageId, streamId, version, range } = ref.attrs
        ref.node.attrs = keepBlockId(ref.attrs, { messageId, streamId, version, range })
      }
      changed = true
    }
  }
  const pinnable = references.filter((ref) => !unreadable.has(ref) && !settled.has(ref))

  const versions = new Map<ReferenceNode, { source: Message; version: number }>()
  const versionKeys: MessageVersionKey[] = []
  for (const ref of pinnable) {
    const source = sourcesById.get(ref.messageId)
    if (!source) {
      throw referenceError(MessageReferenceErrorCodes.SOURCE_NOT_FOUND, "Referenced message not found")
    }
    const requested = readVersion(ref.attrs.version)
    const version = requested ?? source.revision
    if (version > source.revision) {
      throw referenceError(MessageReferenceErrorCodes.VERSION_NOT_FOUND, "Referenced message version does not exist")
    }
    versions.set(ref, { source, version })
    if (version !== source.revision) versionKeys.push({ messageId: ref.messageId, versionNumber: version })
  }

  const versionRows = await MessageVersionRepository.findByMessageVersions(db, params.workspaceId, versionKeys)

  const quoteAuthorIds = new Set<string>()
  for (const ref of pinnable) {
    if (ref.isQuote) quoteAuthorIds.add(versions.get(ref)!.source.authorId)
  }
  const authorNames = await resolveActorNames(db, params.workspaceId, quoteAuthorIds)

  for (const ref of pinnable) {
    const { source, version } = versions.get(ref)!
    const pinnedDoc =
      version === source.revision
        ? source.contentJson
        : versionRows.get(messageVersionKey(ref.messageId, version))?.contentJson
    if (!pinnedDoc) {
      throw referenceError(MessageReferenceErrorCodes.VERSION_NOT_FOUND, "Referenced message version does not exist")
    }

    const requestedRange = readRange(ref.attrs.range)
    let range: ContentRange | null = null
    if (requestedRange) {
      range = validateRange(pinnedDoc, requestedRange)
    } else if (ref.isQuote) {
      try {
        range = locateSnippetRange(pinnedDoc, ref.attrs.snippet)
      } catch (error) {
        const unlocatable = error instanceof HttpError && error.code === MessageReferenceErrorCodes.RANGE_NOT_FOUND
        const preExisting =
          readVersion(ref.attrs.version) === null && legacyKeys.has(legacyQuoteKey(ref.messageId, ref.attrs.snippet))
        if (!unlocatable || !preExisting) throw error
        continue
      }
    }

    if (ref.isQuote) {
      const authorName =
        authorNames.get(source.authorId) ??
        (typeof ref.attrs.authorName === "string" && ref.attrs.authorName.length > 0 ? ref.attrs.authorName : "Unknown")
      const next = keepBlockId(ref.attrs, {
        messageId: source.id,
        streamId: source.streamId,
        authorName,
        authorId: source.authorId,
        actorType: source.authorType,
        snippet: sliceReferenceContent(pinnedDoc, range).contentMarkdown,
        version,
        range,
      })
      if (
        Object.keys(ref.attrs).length !== Object.keys(next).length ||
        ref.attrs.messageId !== next.messageId ||
        ref.attrs.streamId !== next.streamId ||
        ref.attrs.authorName !== next.authorName ||
        ref.attrs.authorId !== next.authorId ||
        ref.attrs.actorType !== next.actorType ||
        ref.attrs.snippet !== next.snippet ||
        readVersion(ref.attrs.version) !== next.version ||
        !sameRange(readRange(ref.attrs.range), next.range)
      ) {
        ref.node.attrs = next
        changed = true
      }
      continue
    }

    if (readVersion(ref.attrs.version) !== version || !sameRange(readRange(ref.attrs.range), range)) {
      ref.node.attrs = { ...ref.attrs, version, range }
      changed = true
    }
  }

  return changed ? { contentJson, changed } : { contentJson: params.contentJson, changed: false }
}
