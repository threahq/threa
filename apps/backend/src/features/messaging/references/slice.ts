import { sliceContent } from "@threahq/prosemirror"
import type { ContentRange, JSONContent } from "@threahq/types"

import { deriveContentMarkdown } from "../content"

export interface ReferenceContent {
  contentJson: JSONContent
  contentMarkdown: string
}

export function sliceReferenceContent(contentJson: JSONContent, range: ContentRange | null): ReferenceContent {
  const sliced = range ? sliceContent(contentJson, range.from, range.to) : contentJson
  return { contentJson: sliced, contentMarkdown: deriveContentMarkdown(sliced) }
}
