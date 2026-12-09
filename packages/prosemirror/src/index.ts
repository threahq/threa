/**
 * @threahq/prosemirror - Shared ProseMirror utilities
 *
 * This package provides bidirectional conversion between Markdown text
 * and ProseMirror JSON format, ensuring consistent handling across
 * frontend (TipTap editor) and backend (AI agents, external integrators).
 */

export {
  serializeToMarkdown,
  parseMarkdown,
  normalizeMarkdownTables,
  attachmentReferenceLabel,
  INLINE_MARKDOWN_PATTERN,
  type MentionTypeLookup,
  type EmojiLookup,
  type ParseMarkdownOptions,
} from "./markdown"
export { extractMath, splitMathTokens, scanMathSpans, unescapeTableCellTex, type MathPart } from "./math"
export {
  escapeMarkdownLinkText,
  unescapeMarkdownLinkText,
  escapeMarkdownLinkTitle,
  unescapeMarkdownLinkTitle,
  serializeAttachmentMetadata,
  parseAttachmentMetadata,
  type ParsedAttachmentMetadata,
} from "./attachment-markdown"
export {
  buildQuoteHref,
  isValidPin,
  parseQuoteHref,
  privateQuoteAttrs,
  buildAgentBlockHref,
  parseAgentBlockHref,
  buildSharedMessageHref,
  parseSharedMessageHref,
  buildMemoHref,
  parseMemoHref,
  buildDocHref,
  parseDocHref,
  buildGiphyHref,
  parseGiphyHref,
  parseMentionPointerHref,
  type ReferencePin,
  type QuoteHref,
  type AgentBlockHref,
  type SharedMessageHref,
  type MemoHref,
  type DocHref,
  type GiphyHref,
  type MentionPointerType,
  type MentionHrefPointer,
  type ChannelHrefPointer,
  type ActorHrefPointer,
} from "./pointer-urls"
export {
  repairMessageReferences,
  type MessageReferenceResolver,
  type ResolvedMessageReference,
} from "./message-reference-repair"
export { LEAF_NODE_TYPES, CONTAINER_NODE_TYPES, UnknownNodeTypeError, nodeSize, docContentSize } from "./positions"
export { ensureBlockIds } from "./block-ids"
export { sliceContent, isRangeValid, normalizeRange, isEmptySlice } from "./slice"
export { resolveSelectionRange, type SelectionRangeInput } from "./selection-range"
export {
  collectAttachmentReferenceIds,
  collectInlineAttachmentIds,
  collectGiphyEmbeds,
  collectLinkUrls,
  collectQuoteReplyMessageIds,
  collectAgentBlockAuthorIds,
  collectMemoEmbedIds,
  collectDocEmbeds,
  collectDocEmbedIds,
  collectExternalLinkOrigins,
  collectMentionActorRefs,
  collectMentionSlugs,
  collectChannelStreamIds,
  collectUnresolvedMentionSlugs,
  collectUnresolvedChannelLinkSlugs,
  mapMentionAndChannelNodes,
  unresolvedTriggersToText,
  type GiphyEmbedRef,
  extractGiphyRefs,
  extractMemoRefs,
  type MemoEmbedRef,
} from "./extractors"

export type { ContentRange, JSONContent, JSONContentMark, ThreaDocument } from "@threahq/types"
