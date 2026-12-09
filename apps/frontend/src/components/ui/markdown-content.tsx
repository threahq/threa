import { memo, useMemo, type ReactNode } from "react"
import Markdown, { type Options } from "react-markdown"
import remarkGfm from "remark-gfm"
import rehypeKatex from "rehype-katex"
import rehypeRaw from "rehype-raw"
import rehypeSanitize, { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize"
import "katex/dist/katex.min.css"
import { extractMath, normalizeMarkdownTables, parseDocHref, parseMentionPointerHref } from "@threahq/prosemirror"
import { APP_LINK_SCHEME } from "@threahq/types"
import { cn } from "@/lib/utils"
import { markdownComponents } from "@/lib/markdown/components"
import { remarkThreaMath } from "@/lib/markdown/remark-math"
import { remarkQuoteBreaks } from "@/lib/markdown/remark-quote-breaks"
import { rehypeLinkedImages } from "@/lib/markdown/rehype-linked-images"
import { rehypeMediaRows } from "@/lib/markdown/rehype-media-rows"
import { KATEX_OPTIONS } from "@/lib/markdown/katex-options"
import { MentionProvider, type MentionType } from "@/lib/markdown/mention-context"
import { AttachmentProvider } from "@/lib/markdown/attachment-context"
import { MarkdownBlockProvider } from "@/lib/markdown/markdown-block-context"
import type { Mentionable } from "@/components/editor/triggers/types"

export { AttachmentProvider }

const remarkPlugins = [remarkGfm, remarkQuoteBreaks, remarkThreaMath]
const rehypePlugins: Options["rehypePlugins"] = [rehypeLinkedImages, rehypeMediaRows, [rehypeKatex, KATEX_OPTIONS]]

const htmlSanitizeSchema: SanitizeSchema = {
  ...defaultSchema,
  strip: [...(defaultSchema.strip ?? []), "style"],
  tagNames: defaultSchema.tagNames?.filter((tag) => tag !== "source"),
  attributes: {
    ...defaultSchema.attributes,
    span: [...(defaultSchema.attributes?.span ?? []), ["className", "math", "math-inline", "math-display"]],
  },
}
const htmlRehypePlugins: Options["rehypePlugins"] = [
  rehypeRaw,
  [rehypeSanitize, htmlSanitizeSchema],
  rehypeLinkedImages,
  rehypeMediaRows,
  [rehypeKatex, KATEX_OPTIONS],
]

interface MarkdownContentProps {
  content: string
  className?: string
  messageId?: string
  allowHtml?: boolean
}

function urlTransform(url: string): string {
  if (url.startsWith("attachment:")) {
    return url
  }
  if (url.startsWith("quote:")) {
    return url
  }
  if (url.startsWith("shared-message:")) {
    return url
  }
  if (url.startsWith("memo:")) {
    return url
  }
  if (url.startsWith("agent:")) {
    return url
  }
  if (url.startsWith(APP_LINK_SCHEME)) {
    return url
  }
  if (url.startsWith("giphy:")) {
    return url
  }
  if (parseDocHref(url)) {
    return url
  }
  if (parseMentionPointerHref(url)) {
    return url
  }
  const protocols = ["http:", "https:", "mailto:", "tel:"]
  const parsed = url.includes(":") ? url.split(":")[0] + ":" : ""
  if (protocols.includes(parsed) || url.startsWith("/") || url.startsWith("#")) {
    return url
  }
  return ""
}

export const MarkdownContent = memo(function MarkdownContent({
  content,
  className,
  messageId,
  allowHtml,
}: MarkdownContentProps) {
  const normalizedContent = useMemo(() => extractMath(normalizeMarkdownTables(content)), [content])
  const body = (
    <div className={cn("markdown-content min-w-0 break-words", className)}>
      <Markdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={allowHtml ? htmlRehypePlugins : rehypePlugins}
        components={markdownComponents}
        urlTransform={urlTransform}
      >
        {normalizedContent}
      </Markdown>
    </div>
  )
  if (messageId) {
    return <MarkdownBlockProvider messageId={messageId}>{body}</MarkdownBlockProvider>
  }
  return body
})

interface MarkdownWithMentionsProps {
  content: string
  className?: string
  mentionables: Mentionable[]
}

export function MarkdownWithMentions({ content, className, mentionables }: MarkdownWithMentionsProps) {
  return (
    <MentionProvider mentionables={mentionables}>
      <MarkdownContent content={content} className={className} />
    </MentionProvider>
  )
}

export interface MentionableMarkdownWrapperProps {
  children: ReactNode
  mentionables: Mentionable[]
  onMentionClick?: (slug: string, type: MentionType, id?: string) => void
}

export function MentionableMarkdownWrapper({
  children,
  mentionables,
  onMentionClick,
}: MentionableMarkdownWrapperProps) {
  return (
    <MentionProvider mentionables={mentionables} onMentionClick={onMentionClick}>
      {children}
    </MentionProvider>
  )
}
