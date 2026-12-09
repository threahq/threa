import { parseMarkdown } from "@threahq/prosemirror"
import type { JSONContent } from "@threahq/types"

export {
  serializeToMarkdown,
  parseMarkdown,
  type MentionTypeLookup,
  type EmojiLookup,
  type ParseMarkdownOptions,
} from "@threahq/prosemirror"

export function isProseMirrorClipboardEvent(event: ClipboardEvent): boolean {
  const html = event.clipboardData?.getData("text/html")
  return !!html && html.includes("data-pm-slice")
}

export function parsePromptMarkdown(markdown: string): JSONContent {
  return parseMarkdown(markdown, undefined, undefined, {
    enableMentions: false,
    enableChannels: false,
    enableSlashCommands: false,
    enableEmoji: false,
  })
}
