import { serializeToMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"
import { normalizeMessage } from "../emoji"

export function deriveContentMarkdown(contentJson: JSONContent): string {
  return normalizeMessage(serializeToMarkdown(contentJson))
}
