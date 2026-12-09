import { parseMarkdown, serializeToMarkdown } from "@threahq/prosemirror"
import { type JSONContent, type ThreaDocument, validateContent } from "@threahq/types"
import { normalizeMessage, toEmoji } from "../emoji"

export interface StreamDescriptionInput {
  description?: string
  descriptionJson?: JSONContent
}

export interface NormalizedStreamDescription {
  description: string | null
  descriptionJson: ThreaDocument | null
}

export function normalizeStreamDescription(input: StreamDescriptionInput): NormalizedStreamDescription | undefined {
  let json: JSONContent
  if (input.descriptionJson !== undefined) {
    json = input.descriptionJson
  } else if (input.description !== undefined) {
    json = parseMarkdown(normalizeMessage(input.description), undefined, toEmoji)
  } else {
    return undefined
  }

  const markdown = normalizeMessage(serializeToMarkdown(json))
  if (!markdown.trim()) {
    return { description: null, descriptionJson: null }
  }
  return { description: markdown, descriptionJson: validateContent(json) }
}
