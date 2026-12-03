import type { Components } from "react-markdown"
import { Children, isValidElement, type ReactNode, type MouseEvent } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import {
  parseAgentBlockHref,
  parseAttachmentMetadata,
  parseGiphyHref,
  parseMemoHref,
  parseDocHref,
  parseMentionPointerHref,
  parseQuoteHref,
  parseSharedMessageHref,
} from "@threahq/prosemirror"
import { APP_LINK_SCHEME, parseAppLinkHref, type ContentRange } from "@threahq/types"
import { cn } from "@/lib/utils"
import { resolveInternalAppPath } from "@/lib/internal-url"
import { buildConversationPanelPath } from "@/lib/stream-links"
import { classifyDraftLink } from "@/lib/in-app-links"
import { describeExternalLink } from "@/lib/external-links"
import { ExternalLink } from "@/components/external-link/external-link"
import {
  InAppLinkInline,
  ConversationLinkInline,
  DelegationLinkInline,
} from "@/components/in-app-link/in-app-link-inline"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { MemoChip } from "@/components/memo-embed/memo-chip"
import { DocChipLink } from "@/components/docs/doc-chip-link"
import { GifChip } from "@/components/giphy/gif-chip"
import { AppLink, appLinkDestinationLabel, appLinkHrefFromGoPath } from "@/components/in-app-link/app-link"
import { AttachmentChip } from "@/components/timeline/attachment-chip"
import { InlineAttachmentImage } from "@/components/timeline/attachment-thumbnail"
import { isSingleImage } from "./rehype-media-rows"
import { PointerMentionChip, ProcessedChildren } from "./mention-renderer"
import { useAttachmentContext } from "./attachment-context"
import { PENDING_STATE_LABELS } from "@/lib/attachments/pending-state"
import { useLinkPreviewContext } from "./link-preview-context"
import { PrivateQuoteBlock, QuoteReplyBlock } from "./quote-reply-block"
import { AgentBlock } from "./agent-block"
import { BlockquoteBlock } from "./blockquote-block"
import { SharedMessagePointerBlock } from "./shared-message-block"
import CodeBlock from "./code-block"

// The serializer emits these prefixes verbatim, no marks or extra text. Match
// the shape exactly so a mixed paragraph like "FYI Shared a message from
// [Alice](...)" doesn't get hijacked into a pointer block.
const SHARED_MESSAGE_PREFIX = "Shared a message from "
const QUOTE_ATTRIBUTION_PREFIX = "— "

/**
 * Resolve a `<p>` (or `<p>`-shaped node's children) that matches the exact
 * serializer-produced "prefix text + single anchor" pattern. Returns the
 * parsed href payload plus the anchor's plain-text content (the human-readable
 * author name) when matched, `null` otherwise.
 */
function matchAnchorParagraph<T>(
  children: ReactNode,
  expectedPrefix: string,
  parseHref: (href: string) => T | null
): (T & { linkText: string }) | null {
  const arr = Children.toArray(children)
  if (arr.length !== 2) return null
  const [prefix, anchor] = arr
  if (prefix !== expectedPrefix) return null
  if (!isValidElement(anchor)) return null
  const props = anchor.props as Record<string, unknown>
  if (typeof props.href !== "string") return null
  const parsed = parseHref(props.href)
  if (!parsed) return null
  return { ...parsed, linkText: extractTextFromChildren(props.children as ReactNode) }
}

/**
 * Detects whether a paragraph's children are *exactly* the serializer-produced
 * shared-message pointer line (prefix text + a `shared-message:` anchor and
 * nothing else). Mixed paragraphs that happen to contain such a link are
 * intentionally not matched — they'd lose their surrounding text.
 */
function findSharedMessageInChildren(children: ReactNode): {
  streamId: string
  messageId: string
  authorName: string
  conversationId?: string
  version: number | null
  range: ContentRange | null
} | null {
  const match = matchAnchorParagraph(children, SHARED_MESSAGE_PREFIX, parseSharedMessageHref)
  if (!match) return null
  return {
    streamId: match.streamId,
    messageId: match.messageId,
    authorName: match.linkText,
    conversationId: match.conversationId,
    version: match.version ?? null,
    range: match.range ?? null,
  }
}

/**
 * Walk a blockquote's children for the serializer's quote-reply attribution
 * paragraph: a `<p>` whose children are exactly "— " followed by a single
 * `quote:` anchor. Returns the parsed metadata plus the children that come
 * before that paragraph (the actual quoted content), or `null` if this is
 * a regular blockquote or the last paragraph isn't an exact attribution shape.
 */
function extractQuoteReplyFromChildren(children: ReactNode): {
  authorName: string
  streamId: string
  messageId: string
  authorId: string
  actorType: string
  isPrivate: boolean
  quotedContent: ReactNode[]
} | null {
  const childArray: ReactNode[] = Children.toArray(children)

  for (let i = childArray.length - 1; i >= 0; i--) {
    const child = childArray[i]
    if (!isValidElement(child)) continue

    const props = child.props as Record<string, unknown>
    const match = matchAnchorParagraph(props.children as ReactNode, QUOTE_ATTRIBUTION_PREFIX, parseQuoteHref)
    if (match) {
      return {
        authorName: match.linkText,
        streamId: match.streamId,
        messageId: match.messageId,
        authorId: match.authorId,
        actorType: match.actorType,
        isPrivate: match.private === true,
        quotedContent: childArray.slice(0, i),
      }
    }
  }

  return null
}

/**
 * Walk a blockquote's children for the serializer's agent-block attribution
 * paragraph: the FIRST `<p>`, whose children are exactly "— " followed by a
 * single `agent:` anchor. Attribution leads here (a quote reply's trails), so
 * the two blockquote-shaped nodes never claim each other's markdown.
 */
function extractAgentBlockFromChildren(children: ReactNode): {
  authorId: string
  authorName: string
  body: ReactNode[]
} | null {
  const childArray: ReactNode[] = Children.toArray(children)
  for (let i = 0; i < childArray.length; i++) {
    const child = childArray[i]
    // Whitespace between blocks is a child too; the attribution must be the
    // first ELEMENT, and anything before it disqualifies the blockquote.
    if (!isValidElement(child)) continue
    const props = child.props as Record<string, unknown>
    const match = matchAnchorParagraph(props.children as ReactNode, QUOTE_ATTRIBUTION_PREFIX, parseAgentBlockHref)
    if (!match) return null
    return { authorId: match.authorId, authorName: match.linkText, body: childArray.slice(i + 1) }
  }
  return null
}

function extractTextFromChildren(children: ReactNode): string {
  if (typeof children === "string") return children
  if (typeof children === "number") return String(children)
  if (!children) return ""
  if (Array.isArray(children)) return children.map(extractTextFromChildren).join("")
  if (isValidElement(children)) {
    const props = children.props as Record<string, unknown>
    return extractTextFromChildren(props.children as ReactNode)
  }
  return ""
}

const BARE_MESSAGE_ID = /^msg_[0-9A-HJKMNP-TV-Z]{26}$/i

// The pointer parsers accept any non-empty segments; only id-shaped ones get
// navigation, so a junk href can't become a navigable chip.
const isIdShaped = (value: string, prefix: string) => value.startsWith(prefix) && value.length > prefix.length

function MarkdownLink({
  href,
  title,
  singleImage,
  children,
}: {
  href?: string
  title?: string
  /** An inline image alone on its row (`rehypeMediaRows`). */
  singleImage?: boolean
  children: ReactNode
}) {
  const attachmentContext = useAttachmentContext()
  const linkPreviewContext = useLinkPreviewContext()
  const navigate = useNavigate()
  const { workspaceId } = useParams<{ workspaceId: string }>()

  const sharedMessage = href ? parseSharedMessageHref(href) : null
  const quote = href ? parseQuoteHref(href) : null
  const messagePointer = sharedMessage ?? quote
  if (messagePointer) {
    const authoredLabel = extractTextFromChildren(children)
    const label = BARE_MESSAGE_ID.test(authoredLabel) ? "Message" : authoredLabel
    // Parsed but not id-shaped: the target would be junk. Render inert text —
    // never the dead custom-protocol anchor the external branch would produce.
    if (!isIdShaped(messagePointer.streamId, "stream_") || !isIdShaped(messagePointer.messageId, "msg_")) {
      return <span>{label}</span>
    }
    if (!workspaceId || quote?.private) return <span>{label}</span>

    const target = sharedMessage?.conversationId
      ? buildConversationPanelPath(workspaceId, sharedMessage.conversationId, sharedMessage.messageId)
      : `/w/${workspaceId}/s/${messagePointer.streamId}?m=${messagePointer.messageId}`

    if (BARE_MESSAGE_ID.test(authoredLabel)) {
      return (
        <InAppLinkInline
          href={target}
          workspaceId={workspaceId}
          streamId={messagePointer.streamId}
          messageId={messagePointer.messageId}
          fallbackLabel="Message"
        />
      )
    }

    return (
      <Link
        to={target}
        className="break-all text-primary underline underline-offset-4 hover:text-primary/80 [&_span]:[text-decoration:inherit]"
      >
        <ProcessedChildren>{children}</ProcessedChildren>
      </Link>
    )
  }

  // `memo:` reference — render the inline memo chip. The hydrated preview card
  // renders separately below the message (`MemoPreviewList`). The chip links to
  // the memo in the memory explorer.
  // `giphy:` reference — render the inline chip; the GIF preview surfaces below
  // the message (`GiphyPreviewList`), like memo cards and attachments.
  const giphyHref = href ? parseGiphyHref(href) : null
  if (giphyHref) {
    return <GifChip label={<ProcessedChildren>{children}</ProcessedChildren>} />
  }

  if (href?.startsWith(APP_LINK_SCHEME)) {
    return <AppLink href={href} label={<ProcessedChildren>{children}</ProcessedChildren>} />
  }

  const docHref = href ? parseDocHref(href) : null
  if (docHref) {
    return (
      <DocChipLink docId={docHref.docId} blockId={docHref.blockId} fallbackTitle={extractTextFromChildren(children)} />
    )
  }

  const memoHref = href ? parseMemoHref(href) : null
  if (memoHref) {
    const label = <MemoChip label={<ProcessedChildren>{children}</ProcessedChildren>} />
    // Outside a workspace route there's no memory explorer to link to — render
    // the chip without an anchor rather than an `href="#"` that jumps to top.
    if (!workspaceId) return label
    const target = `/w/${workspaceId}/memory?memo=${memoHref.memoId}`
    const handleClick = (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      navigate(target)
    }
    return (
      <a href={target} onClick={handleClick} className="no-underline">
        {label}
      </a>
    )
  }

  // `user:`/`persona:`/`bot:`/`broadcast:`/`channel:` pointer — render the inline
  // mention/channel chip (INV-64). The id rides on the href; the slug is the link
  // text. Rendered directly (not via ProcessedChildren) so the label isn't
  // re-scanned as a bare `@slug`.
  const mentionPointer = href ? parseMentionPointerHref(href) : null
  if (mentionPointer) {
    const label = extractTextFromChildren(children)
    const sigil = mentionPointer.kind === "channel" ? "#" : "@"
    const slug = label.startsWith(sigil) ? label.slice(sigil.length) : label
    return <PointerMentionChip pointer={mentionPointer} slug={slug} />
  }

  if (href?.startsWith("attachment:")) {
    const attachmentId = href.replace("attachment:", "")
    const { mimeType, display } = parseAttachmentMetadata(title)

    // Still uploading/scanning, failed, or quarantined: the bytes may not
    // exist (or must not be served), and the status chip below the message
    // already says so — a healthy-looking clickable link here would
    // contradict it. Render muted (no link affordance) until the state
    // settles (the socket patch / bootstrap overlay re-renders this when it
    // does). It stays TAPPABLE: activating routes through openAttachment,
    // whose pending guard toasts the reason — on touch there is no hover, so
    // a tap is the only way a phone user can learn why the link is dimmed.
    const pendingState = attachmentContext?.getAttachmentPendingState(attachmentId) ?? null
    if (pendingState) {
      return (
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault()
            attachmentContext?.openAttachment(attachmentId, false)
          }}
          title={PENDING_STATE_LABELS[pendingState]}
          aria-label={`${extractTextFromChildren(children)} — ${PENDING_STATE_LABELS[pendingState]}`}
        >
          <AttachmentChip
            label={<ProcessedChildren>{children}</ProcessedChildren>}
            mimeType={mimeType}
            status="pending"
          />
        </button>
      )
    }

    // A pill reference to an inline image elsewhere in the body stays a chip.
    const inlineImage = display === "inline" ? attachmentContext?.inlineImages.get(attachmentId) : undefined
    if (attachmentContext && inlineImage) {
      return (
        <InlineAttachmentImage
          workspaceId={attachmentContext.workspaceId}
          attachmentId={attachmentId}
          filename={inlineImage.filename}
          width={inlineImage.width}
          height={inlineImage.height}
          single={!!singleImage}
          onOpen={attachmentContext.openAttachment}
        />
      )
    }

    const handleClick = (e: MouseEvent) => {
      e.preventDefault()
      attachmentContext?.openAttachment(attachmentId, e.metaKey || e.ctrlKey)
    }

    const handleMouseEnter = () => {
      attachmentContext?.setHoveredAttachmentId(attachmentId)
    }

    const handleMouseLeave = () => {
      attachmentContext?.setHoveredAttachmentId(null)
    }

    return (
      <button type="button" onClick={handleClick} onMouseEnter={handleMouseEnter} onMouseLeave={handleMouseLeave}>
        <AttachmentChip label={<ProcessedChildren>{children}</ProcessedChildren>} mimeType={mimeType} />
      </button>
    )
  }

  // Regular link — sync hover with link preview context
  const handleMouseEnter = () => {
    if (href) linkPreviewContext?.setHoveredLinkUrl(href)
  }

  const handleMouseLeave = () => {
    linkPreviewContext?.setHoveredLinkUrl(null)
  }

  const internalPath = href ? resolveInternalAppPath(href) : null

  // In-app stream/message/conversation links render as the same named chip the
  // composer shows. Stream cards are suppressed in `link-preview-list`; message
  // and conversation keep their below-message card (the chip is a compact
  // reference, the card the rich preview). Keyed on URL classification so old and
  // new messages render identically.
  const inAppRef = href ? classifyDraftLink(href) : null
  if (inAppRef && (inAppRef.kind === "stream" || inAppRef.kind === "message") && workspaceId) {
    return (
      <InAppLinkInline
        href={inAppRef.url}
        workspaceId={workspaceId}
        streamId={inAppRef.streamId}
        messageId={inAppRef.kind === "message" ? inAppRef.messageId : null}
        fallbackLabel={extractTextFromChildren(children)}
      />
    )
  }
  if (inAppRef && inAppRef.kind === "conversation" && workspaceId) {
    return <ConversationLinkInline href={inAppRef.url} workspaceId={workspaceId} />
  }
  if (inAppRef && inAppRef.kind === "delegation" && workspaceId) {
    return <DelegationLinkInline href={inAppRef.url} workspaceId={workspaceId} />
  }

  // A `/go/<place>` URL is an `app:` link from outside the app. Inside a
  // workspace it opens the place directly instead of leaving the workspace for
  // the top-level redirect route; a bare URL takes the place's name.
  const goAppHref = internalPath ? appLinkHrefFromGoPath(internalPath) : null
  const goDestination = goAppHref ? parseAppLinkHref(goAppHref) : null
  if (goAppHref && goDestination && workspaceId) {
    const label =
      extractTextFromChildren(children) === href ? (
        appLinkDestinationLabel(goDestination)
      ) : (
        <ProcessedChildren>{children}</ProcessedChildren>
      )
    return <AppLink href={goAppHref} label={label} />
  }

  if (internalPath) {
    // Modifier-clicks and middle-clicks fall through to the native <a> so the
    // user still gets "open in new tab" / right-click menu semantics.
    const handleInternalClick = (e: MouseEvent<HTMLAnchorElement>) => {
      if (e.defaultPrevented) return
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      navigate(internalPath)
    }
    return (
      <a
        href={href}
        onClick={handleInternalClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="break-all text-primary underline underline-offset-4 hover:text-primary/80 [&_span]:[text-decoration:inherit]"
      >
        <ProcessedChildren>{children}</ProcessedChildren>
      </a>
    )
  }

  // The message-level long-press hook skips its timer when the touch starts
  // inside an <a href> (via deferToNativeLinks: true), so long-press here gets
  // the native browser menu (e.g. "Open in Firefox", "Copy link") instead of
  // the message drawer.
  // Only inside a message: site icons mark the links people post, not the links in other rendered markdown.
  const external = href && linkPreviewContext ? describeExternalLink(href) : null
  if (href && external) {
    return (
      <ExternalLink
        href={href}
        link={external}
        bare={extractTextFromChildren(children) === href}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <ProcessedChildren>{children}</ProcessedChildren>
      </ExternalLink>
    )
  }

  return (
    // break-all so long URLs wrap inside the message column instead of
    // forcing horizontal overflow (URLs rarely contain whitespace).
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className="break-all text-primary underline underline-offset-4 hover:text-primary/80 [&_span]:[text-decoration:inherit]"
    >
      <ProcessedChildren>{children}</ProcessedChildren>
    </a>
  )
}

export const markdownComponents: Components = {
  // Headers - scaled for message context, process @mentions, #channels, and :emoji:
  h1: ({ children }) => (
    <h1 className="text-xl font-bold mt-4 mb-2 first:mt-0">
      <ProcessedChildren>{children}</ProcessedChildren>
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-lg font-bold mt-3 mb-2 first:mt-0">
      <ProcessedChildren>{children}</ProcessedChildren>
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-base font-semibold mt-3 mb-1 first:mt-0">
      <ProcessedChildren>{children}</ProcessedChildren>
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-sm font-semibold mt-2 mb-1 first:mt-0">
      <ProcessedChildren>{children}</ProcessedChildren>
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="text-sm font-medium mt-2 mb-1 first:mt-0">
      <ProcessedChildren>{children}</ProcessedChildren>
    </h5>
  ),
  h6: ({ children }) => (
    <h6 className="text-sm font-medium text-muted-foreground mt-2 mb-1 first:mt-0">
      <ProcessedChildren>{children}</ProcessedChildren>
    </h6>
  ),

  // Paragraphs - process @mentions, #channels, and :emoji:. If the paragraph
  // carries a shared-message: anchor, swap the whole paragraph for the pointer
  // card (the serializer emits a single-line paragraph for each share, so
  // this lossless swap is always correct).
  p: ({ children }) => {
    const share = findSharedMessageInChildren(children)
    if (share) {
      return (
        <SharedMessagePointerBlock
          streamId={share.streamId}
          messageId={share.messageId}
          authorName={share.authorName}
          conversationId={share.conversationId}
          version={share.version}
          range={share.range}
        />
      )
    }
    return (
      <p className="mb-2 last:mb-0">
        <ProcessedChildren>{children}</ProcessedChildren>
      </p>
    )
  },

  // Links - handles both regular links and attachment:// URLs
  // [&_span] ensures inline-flex elements like TriggerChips inherit underline decoration
  a: ({ href, title, children, node }) => (
    <MarkdownLink href={href} title={title} singleImage={isSingleImage(node)}>
      {children}
    </MarkdownLink>
  ),

  // Inline only. Blocks are detected in `pre`, never here: remark sets
  // `language-*` on the inner <code> only when the fence declared one, so a bare
  // ``` fence reaches this branch and loses `white-space: pre`.
  //
  // break-all so long identifiers, paths, or tokens inside backticks wrap inside
  // the message column instead of overflowing.
  code: ({ children }) => (
    <code className="bg-muted px-1.5 py-0.5 rounded text-sm font-mono break-all">{children}</code>
  ),

  pre: ({ children }) => {
    const inner = Children.toArray(children).find(isValidElement) as
      | { props?: { className?: string; children?: ReactNode } }
      | undefined
    const className = inner?.props?.className ?? ""
    // \S+ so info words with symbols (c#, c++) reach the registry intact;
    // className is space-joined, so the capture stops at the next class.
    const language = /language-(\S+)/.exec(className)?.[1] ?? "text"
    // The whole <pre>, not just its <code>: embedded HTML can put markup inside
    // the code, or leave the <code> out.
    return <CodeBlock language={language}>{extractTextFromChildren(children)}</CodeBlock>
  },

  strong: ({ children }) => (
    <strong className="font-semibold">
      <ProcessedChildren>{children}</ProcessedChildren>
    </strong>
  ),

  em: ({ children }) => (
    <em className="italic">
      <ProcessedChildren>{children}</ProcessedChildren>
    </em>
  ),

  // Strikethrough (GFM) - [&_span] ensures inline-flex elements like TriggerChips inherit decoration
  del: ({ children }) => (
    <del className="line-through text-muted-foreground [&_span]:[text-decoration:inherit]">
      <ProcessedChildren>{children}</ProcessedChildren>
    </del>
  ),

  // Blockquote — detect quote-reply attribution pattern (quote: protocol link)
  blockquote: ({ children }) => {
    const agentBlock = extractAgentBlockFromChildren(children)
    if (agentBlock) {
      return (
        <AgentBlock authorId={agentBlock.authorId} authorName={agentBlock.authorName}>
          {agentBlock.body}
        </AgentBlock>
      )
    }
    const quoteReply = extractQuoteReplyFromChildren(children)
    if (quoteReply?.isPrivate) return <PrivateQuoteBlock />
    if (quoteReply) {
      return (
        <QuoteReplyBlock
          authorName={quoteReply.authorName}
          authorId={quoteReply.authorId}
          actorType={quoteReply.actorType}
          streamId={quoteReply.streamId}
          messageId={quoteReply.messageId}
        >
          {quoteReply.quotedContent}
        </QuoteReplyBlock>
      )
    }
    return <BlockquoteBlock>{children}</BlockquoteBlock>
  },

  ul: ({ children }) => <ul className="list-disc pl-6 my-2">{children}</ul>,
  ol: ({ children }) => <ol className="list-decimal pl-6 my-2">{children}</ol>,
  li: ({ children, className }) => {
    const isTaskItem = className?.includes("task-list-item")
    return (
      <li className={cn("mb-1", isTaskItem && "list-none -ml-6")}>
        <ProcessedChildren>{children}</ProcessedChildren>
      </li>
    )
  },

  // Task list checkboxes (read-only)
  input: ({ type, checked }) => {
    if (type === "checkbox") {
      return <Checkbox checked={checked} disabled className="inline-grid mr-2 align-text-bottom cursor-default" />
    }
    return null
  },

  // Tables — Shadcn UI Table; its own wrapper is the horizontal scroller.
  // `w-max` sizes to content, not to the message column: at column width the
  // auto layout crushes each column to its minimum, and `break-all` on inline
  // code makes that minimum one character. Cells cap at 70vw so a prose-heavy
  // column can't run away instead — `anywhere` rather than `break-word` because
  // only `anywhere` lowers min-content, so a cell holding one unbreakable token
  // can be sized down to that cap at all.
  table: ({ children }) => (
    <div className="my-2">
      <Table className="w-max min-w-full table-auto [&_code]:[overflow-wrap:anywhere] [&_code]:[word-break:normal]">
        {children}
      </Table>
    </div>
  ),
  thead: ({ children }) => <TableHeader>{children}</TableHeader>,
  tbody: ({ children }) => <TableBody>{children}</TableBody>,
  tr: ({ children }) => <TableRow>{children}</TableRow>,
  th: ({ children }) => (
    <TableHead className="h-auto max-w-[70vw] px-3 py-2 align-top">
      <ProcessedChildren>{children}</ProcessedChildren>
    </TableHead>
  ),
  td: ({ children }) => (
    <TableCell className="max-w-[70vw] px-3 py-2 align-top">
      <ProcessedChildren>{children}</ProcessedChildren>
    </TableCell>
  ),

  hr: () => <hr className="my-4 border-border" />,

  // Images - render as links (no embedding for external URLs)
  img: ({ src, alt }) => (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-primary underline underline-offset-4 hover:text-primary/80"
    >
      {alt || src}
    </a>
  ),
}
