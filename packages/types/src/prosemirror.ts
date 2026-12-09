import { z } from "zod/v4"

export interface JSONContent {
  type?: string
  attrs?: Record<string, unknown>
  content?: JSONContent[]
  marks?: JSONContentMark[]
  text?: string
}

export interface JSONContentMark {
  type: string
  attrs?: Record<string, unknown>
}

export interface ThreaDocument {
  type: "doc"
  content: ThreaBlockNode[]
}

export const BLOCK_ID_PATTERN = /^blk_[0-9A-HJKMNP-TV-Z]{26}$/

export type ThreaBlockIdAttrs = {
  blockId?: string | null
}

export type ThreaBlockNode =
  | ThreaParagraph
  | ThreaHeading
  | ThreaCodeBlock
  | ThreaBlockquote
  | ThreaQuoteReply
  | ThreaAgentBlock
  | ThreaSharedMessage
  | ThreaBulletList
  | ThreaOrderedList
  | ThreaTaskList
  | ThreaHorizontalRule

export interface ThreaParagraph {
  type: "paragraph"
  attrs?: ThreaBlockIdAttrs
  content?: ThreaInlineNode[]
}

export interface ThreaHeading {
  type: "heading"
  attrs: ThreaBlockIdAttrs & {
    level: 1 | 2 | 3
  }
  content?: ThreaInlineNode[]
}

export interface ThreaCodeBlock {
  type: "codeBlock"
  attrs?: ThreaBlockIdAttrs & {
    language?: string
  }
  content?: ThreaTextNode[]
}

export interface ThreaBlockquote {
  type: "blockquote"
  attrs?: ThreaBlockIdAttrs
  content: ThreaBlockNode[]
}

export interface ContentRange {
  from: number
  to: number
}

export interface ThreaAgentBlock {
  type: "agentBlock"
  attrs: ThreaBlockIdAttrs & {
    authorId: string
    authorName: string
  }
  content: ThreaBlockNode[]
}

export interface ThreaQuoteReply {
  type: "quoteReply"
  attrs: ThreaBlockIdAttrs & {
    messageId: string
    streamId: string
    authorName: string
    authorId: string
    actorType: string
    snippet: string
    version?: number | null
    range?: ContentRange | null
    private?: boolean
  }
}

export interface ThreaSharedMessage {
  type: "sharedMessage"
  attrs: ThreaBlockIdAttrs & {
    messageId: string
    streamId: string
    authorName?: string
    authorId?: string
    actorType?: string
    version?: number | null
    range?: ContentRange | null
  }
}

export interface ThreaBulletList {
  type: "bulletList"
  attrs?: ThreaBlockIdAttrs
  content: ThreaListItem[]
}

export interface ThreaOrderedList {
  type: "orderedList"
  attrs?: ThreaBlockIdAttrs & {
    start?: number
  }
  content: ThreaListItem[]
}

export interface ThreaListItem {
  type: "listItem"
  content: ThreaBlockNode[]
}

export interface ThreaTaskList {
  type: "taskList"
  attrs?: ThreaBlockIdAttrs
  content: ThreaTaskItem[]
}

export interface ThreaTaskItem {
  type: "taskItem"
  attrs: {
    checked: boolean
  }
  content: ThreaBlockNode[]
}

export interface ThreaHorizontalRule {
  type: "horizontalRule"
  attrs?: ThreaBlockIdAttrs
}

export type ThreaInlineNode =
  | ThreaTextNode
  | ThreaMention
  | ThreaChannelLink
  | ThreaEmoji
  | ThreaAttachmentReference
  | ThreaMemoEmbed
  | ThreaDocEmbed
  | ThreaGiphyEmbed
  | ThreaMath
  | ThreaHardBreak

export interface ThreaTextNode {
  type: "text"
  text: string
  marks?: ThreaMark[]
}

export interface ThreaMention {
  type: "mention"
  attrs: {
    id: string
    slug: string
    mentionType: "user" | "persona" | "bot" | "broadcast" | "me"
  }
}

export interface ThreaChannelLink {
  type: "channelLink"
  attrs: {
    id: string
    slug: string
  }
}

export interface ThreaEmoji {
  type: "emoji"
  attrs: {
    shortcode: string
  }
}

export interface ThreaAttachmentReference {
  type: "attachmentReference"
  attrs: {
    id: string
    filename: string
    mimeType: string
    sizeBytes: number | null
    status: "uploading" | "uploaded" | "error"
    imageIndex?: number | null
    error?: string | null
    display?: "pill" | "inline"
  }
}

export interface ThreaMemoEmbed {
  type: "memoEmbed"
  attrs: {
    memoId: string
    title?: string
  }
}

export interface ThreaDocEmbed {
  type: "docEmbed"
  attrs: {
    docId: string
    blockId?: string | null
    title?: string
  }
}

export interface ThreaGiphyEmbed {
  type: "giphyEmbed"
  attrs: {
    giphyUrl: string
    title?: string
    width?: number
    height?: number
  }
}

export interface ThreaMath {
  type: "math"
  attrs: {
    tex: string
    display: boolean
  }
}

export interface ThreaHardBreak {
  type: "hardBreak"
}

export type ThreaMark = ThreaBoldMark | ThreaItalicMark | ThreaStrikeMark | ThreaCodeMark | ThreaLinkMark

export interface ThreaBoldMark {
  type: "bold"
}

export interface ThreaItalicMark {
  type: "italic"
}

export interface ThreaStrikeMark {
  type: "strike"
}

export interface ThreaCodeMark {
  type: "code"
}

export interface ThreaLinkMark {
  type: "link"
  attrs: {
    href: string
    target?: string
    rel?: string
    class?: string
  }
}

const boldMarkSchema = z.object({
  type: z.literal("bold"),
})

const italicMarkSchema = z.object({
  type: z.literal("italic"),
})

const strikeMarkSchema = z.object({
  type: z.literal("strike"),
})

const codeMarkSchema = z.object({
  type: z.literal("code"),
})

const linkMarkSchema = z.object({
  type: z.literal("link"),
  attrs: z.object({
    href: z.string(),
    target: z.string().optional(),
    rel: z.string().optional(),
    class: z.string().optional(),
  }),
})

const threaMarkSchema = z.union([boldMarkSchema, italicMarkSchema, strikeMarkSchema, codeMarkSchema, linkMarkSchema])

const textNodeSchema = z.object({
  type: z.literal("text"),
  text: z.string(),
  marks: z.array(threaMarkSchema).optional(),
})

const mentionNodeSchema = z.object({
  type: z.literal("mention"),
  attrs: z.object({
    id: z.string(),
    slug: z.string(),
    mentionType: z.enum(["user", "persona", "bot", "broadcast", "me"]),
  }),
})

const channelLinkNodeSchema = z.object({
  type: z.literal("channelLink"),
  attrs: z.object({
    id: z.string(),
    slug: z.string(),
  }),
})

const emojiNodeSchema = z.object({
  type: z.literal("emoji"),
  attrs: z.object({
    shortcode: z.string(),
  }),
})

const attachmentReferenceNodeSchema = z.object({
  type: z.literal("attachmentReference"),
  attrs: z.object({
    id: z.string(),
    filename: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().nullable(),
    status: z.enum(["uploading", "uploaded", "error"]),
    imageIndex: z.number().nullable().optional(),
    error: z.string().nullable().optional(),
    display: z.enum(["pill", "inline"]).optional(),
  }),
})

const hardBreakNodeSchema = z.object({
  type: z.literal("hardBreak"),
})

const memoEmbedNodeSchema = z.object({
  type: z.literal("memoEmbed"),
  attrs: z.object({
    memoId: z.string(),
    title: z.string().optional(),
  }),
})

const docEmbedNodeSchema = z.object({
  type: z.literal("docEmbed"),
  attrs: z.object({
    docId: z.string(),
    blockId: z.string().nullish(),
    title: z.string().optional(),
  }),
})

const isGiphyMediaUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value)
    return parsed.protocol === "https:" && (parsed.hostname === "giphy.com" || parsed.hostname.endsWith(".giphy.com"))
  } catch {
    return false
  }
}

const giphyEmbedNodeSchema = z.object({
  type: z.literal("giphyEmbed"),
  attrs: z.object({
    giphyUrl: z.string().refine(isGiphyMediaUrl, "giphyUrl must be an https URL on a *.giphy.com host"),
    title: z.string().optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  }),
})

const mathNodeSchema = z.object({
  type: z.literal("math"),
  attrs: z.object({
    tex: z.string(),
    display: z.boolean(),
  }),
})

const inlineNodeSchema: z.ZodType<ThreaInlineNode> = z.union([
  textNodeSchema,
  mentionNodeSchema,
  channelLinkNodeSchema,
  emojiNodeSchema,
  attachmentReferenceNodeSchema,
  memoEmbedNodeSchema,
  docEmbedNodeSchema,
  giphyEmbedNodeSchema,
  mathNodeSchema,
  hardBreakNodeSchema,
])

const blockIdAttr = { blockId: z.string().regex(BLOCK_ID_PATTERN).nullish() }
const blockIdAttrsSchema = z.object(blockIdAttr).optional()

const paragraphNodeSchema = z.object({
  type: z.literal("paragraph"),
  attrs: blockIdAttrsSchema,
  content: z.array(inlineNodeSchema).optional(),
})

const headingNodeSchema = z.object({
  type: z.literal("heading"),
  attrs: z.object({
    ...blockIdAttr,
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  }),
  content: z.array(inlineNodeSchema).optional(),
})

const codeBlockNodeSchema = z.object({
  type: z.literal("codeBlock"),
  attrs: z
    .object({
      ...blockIdAttr,
      language: z.string().optional(),
    })
    .optional(),
  content: z.array(textNodeSchema).optional(),
})

const horizontalRuleNodeSchema = z.object({
  type: z.literal("horizontalRule"),
  attrs: blockIdAttrsSchema,
})

const blockNodeSchema = z.lazy(() =>
  z.union([
    paragraphNodeSchema,
    headingNodeSchema,
    codeBlockNodeSchema,
    blockquoteNodeSchema,
    quoteReplyNodeSchema,
    agentBlockNodeSchema,
    sharedMessageNodeSchema,
    bulletListNodeSchema,
    orderedListNodeSchema,
    taskListNodeSchema,
    horizontalRuleNodeSchema,
  ])
) as unknown as z.ZodType<ThreaBlockNode>

const listItemNodeSchema = z.object({
  type: z.literal("listItem"),
  content: z.array(blockNodeSchema),
})

const blockquoteNodeSchema = z.object({
  type: z.literal("blockquote"),
  attrs: blockIdAttrsSchema,
  content: z.array(blockNodeSchema),
})

const contentRangeSchema = z
  .object({
    from: z.number().int().nonnegative(),
    to: z.number().int().positive(),
  })
  .refine((range) => range.from < range.to, { message: "range.from must be less than range.to" })

const pinnedAttrs = { version: z.number().int().positive().nullish(), range: contentRangeSchema.nullish() }
const rangeRequiresVersion = {
  check: (attrs: { version?: number | null; range?: unknown }) => attrs.range == null || attrs.version != null,
  message: "A reference range requires a pinned version",
}

const quoteReplyNodeSchema = z.object({
  type: z.literal("quoteReply"),
  attrs: z
    .object({
      ...blockIdAttr,
      messageId: z.string(),
      streamId: z.string(),
      authorName: z.string(),
      authorId: z.string(),
      actorType: z.string(),
      snippet: z.string(),
      ...pinnedAttrs,
    })
    .refine(rangeRequiresVersion.check, { message: rangeRequiresVersion.message }),
})

const agentBlockNodeSchema = z.object({
  type: z.literal("agentBlock"),
  attrs: z.object({
    ...blockIdAttr,
    authorId: z.string().regex(/^(persona_|bot_)[\w-]{1,56}$/),
    authorName: z.string().min(1).max(200),
  }),
  content: z.array(blockNodeSchema),
})

const sharedMessageNodeSchema = z.object({
  type: z.literal("sharedMessage"),
  attrs: z
    .object({
      ...blockIdAttr,
      messageId: z.string(),
      streamId: z.string(),
      authorName: z.string().optional(),
      authorId: z.string().optional(),
      actorType: z.string().optional(),
      ...pinnedAttrs,
    })
    .refine(rangeRequiresVersion.check, { message: rangeRequiresVersion.message }),
})

const bulletListNodeSchema = z.object({
  type: z.literal("bulletList"),
  attrs: blockIdAttrsSchema,
  content: z.array(listItemNodeSchema),
})

const orderedListNodeSchema = z.object({
  type: z.literal("orderedList"),
  attrs: z
    .object({
      ...blockIdAttr,
      start: z.number().optional(),
    })
    .optional(),
  content: z.array(listItemNodeSchema),
})

const taskItemNodeSchema = z.object({
  type: z.literal("taskItem"),
  attrs: z
    .object({
      checked: z.boolean().default(false),
    })
    .default({ checked: false }),
  content: z.array(blockNodeSchema),
})

const taskListNodeSchema = z.object({
  type: z.literal("taskList"),
  attrs: blockIdAttrsSchema,
  content: z.array(taskItemNodeSchema),
})

export const threaDocumentSchema: z.ZodType<ThreaDocument> = z.object({
  type: z.literal("doc"),
  content: z.array(blockNodeSchema),
})

export class ContentValidationError extends Error {
  constructor(public readonly zodError: z.core.$ZodError) {
    super(`Content validation failed: ${zodError.message}`)
    this.name = "ContentValidationError"
  }
}

export function isThreaDocument(content: JSONContent): content is ThreaDocument {
  return threaDocumentSchema.safeParse(content).success
}

export function validateContent(content: JSONContent): ThreaDocument {
  const result = threaDocumentSchema.safeParse(content)
  if (!result.success) {
    throw new ContentValidationError(result.error)
  }
  return result.data
}

export function tryValidateContent(content: JSONContent): ThreaDocument | null {
  const result = threaDocumentSchema.safeParse(content)
  return result.success ? result.data : null
}

export type ThreaNodeType = ThreaBlockNode["type"] | ThreaInlineNode["type"]

export type ThreaMarkType = ThreaMark["type"]
