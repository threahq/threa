import { normalizeRange, resolveSelectionRange, serializeToMarkdown, sliceContent } from "@threahq/prosemirror"
import type { ContentRange, JSONContent } from "@threahq/types"

export interface QuoteSelection {
  text: string
  prefixText: string
}

export interface QuotePin {
  version: number | null
  range: ContentRange | null
  snippet: string
}

export interface QuoteSource {
  contentJson?: JSONContent | null
  revision?: number | null
  contentMarkdown?: string | null
}

export interface PartialQuoteInput {
  contentJson: JSONContent
  revision: number | null
  selectionText: string
  prefixText?: string
}

export function buildPartialQuote(input: PartialQuoteInput): QuotePin | null {
  if (input.revision === null) return null

  const located = resolveSelectionRange(input.contentJson, {
    text: input.selectionText,
    prefixText: input.prefixText,
  })
  if (!located) return null

  const range = normalizeRange(input.contentJson, located)
  const slice = range ? sliceContent(input.contentJson, range.from, range.to) : input.contentJson
  return { version: input.revision, range, snippet: serializeToMarkdown(slice) }
}

export function resolveQuoteSelection(source: QuoteSource | null, selection: QuoteSelection): QuotePin {
  const contentJson = source?.contentJson
  if (!contentJson) return { version: null, range: null, snippet: selection.text }

  const revision = source?.revision ?? null
  const partial = buildPartialQuote({
    contentJson,
    revision,
    selectionText: selection.text,
    prefixText: selection.prefixText,
  })
  if (partial) return partial

  return { version: revision, range: null, snippet: source?.contentMarkdown ?? selection.text }
}

export interface SharePin {
  version: number | null
  range: ContentRange | null
  previewMarkdown: string | null
}

export function resolveShareSelection(source: QuoteSource | null, selection: QuoteSelection): SharePin {
  const contentJson = source?.contentJson
  const revision = source?.revision ?? null
  const whole: SharePin = { version: revision, range: null, previewMarkdown: source?.contentMarkdown ?? null }
  if (!contentJson || revision === null) return whole

  const partial = buildPartialQuote({
    contentJson,
    revision,
    selectionText: selection.text,
    prefixText: selection.prefixText,
  })
  if (!partial || !partial.range) return whole
  return { version: revision, range: partial.range, previewMarkdown: partial.snippet }
}
