/**
 * Slack `mrkdwn` to our markdown. Syntax only — every rule keys off a delimiter or an
 * angle-bracket control sequence, never off the words between them (INV-54).
 *
 * Code spans, fenced blocks and control sequences are rendered once and then held out of the
 * emphasis pass behind a sentinel, so a `_` inside a URL and a `*` inside a link label survive
 * while emphasis spanning a link still works.
 */
const PROTECTED = /(```[\s\S]*?```|`[^`\n]*`|<[^<>]*>)/g
const SENTINEL = /\u0000(\d+)\u0000/g

const BOLD = /(?<![\w*])\*(?=\S)([^*\n]*?)(?<=\S)\*(?![\w*])/g
const ITALIC = /(?<![\w_])_(?=\S)([^_\n]*?)(?<=\S)_(?![\w_])/g
const STRIKE = /(?<![\w~])~(?=\S)([^~\n]*?)(?<=\S)~(?![\w~])/g

const BROADCASTS: Record<string, string> = {
  here: "@here",
  channel: "@channel",
  everyone: "@everyone",
}

/** How a user or channel reference renders; `label` is the display text Slack sent with it, if any. */
export interface SlackMarkdownRefs {
  userRef: (id: string, label: string | null) => string
  channelRef: (id: string, label: string | null) => string
}

const PLAIN_REFS: SlackMarkdownRefs = {
  userRef: (id, label) => `@${label ?? id}`,
  channelRef: (id, label) => `#${label ?? id}`,
}

function unescapeEntities(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
}

const WEB_TARGET = /^(?:https?:\/\/|mailto:)/i

/** A markdown link label with its whitespace collapsed and its brackets escaped. */
export function escapeLinkLabel(label: string): string {
  return label.replace(/\s+/g, " ").replace(/([\\[\]])/g, "\\$1")
}

function escapeLinkTarget(target: string): string {
  return target.replace(/([()])/g, "\\$1").replace(/\s/g, encodeURIComponent)
}

function translateControlSequence(inner: string, refs: SlackMarkdownRefs): string {
  const pipe = inner.indexOf("|")
  const target = unescapeEntities(pipe === -1 ? inner : inner.slice(0, pipe))
  const label = pipe === -1 ? null : unescapeEntities(inner.slice(pipe + 1))

  if (target.startsWith("!")) {
    return BROADCASTS[target.slice(1)] ?? label ?? target.slice(1)
  }
  if (target.startsWith("@")) {
    return refs.userRef(target.slice(1), label || null)
  }
  if (target.startsWith("#")) {
    return refs.channelRef(target.slice(1), label || null)
  }
  // Any other scheme would reach the markdown parser as one of Threa's own pointer links.
  if (!WEB_TARGET.test(target)) {
    return label ?? target
  }
  return label ? `[${escapeLinkLabel(label)}](${escapeLinkTarget(target)})` : target
}

function applyEmphasis(text: string): string {
  return text.replace(BOLD, "**$1**").replace(ITALIC, "*$1*").replace(STRIKE, "~~$1~~")
}

function textToMarkdown(text: string, refs: SlackMarkdownRefs): string {
  const rendered: string[] = []
  const masked = text.replace(/\u0000/g, "").replace(PROTECTED, (match) => {
    rendered.push(match.startsWith("<") ? translateControlSequence(match.slice(1, -1), refs) : unescapeEntities(match))
    return `\u0000${rendered.length - 1}\u0000`
  })
  return unescapeEntities(applyEmphasis(masked)).replace(
    SENTINEL,
    (_match, index: string) => rendered[Number(index)] ?? ""
  )
}

export function slackTextToMarkdown(text: string, refs: Partial<SlackMarkdownRefs> = {}): string {
  return textToMarkdown(text, { ...PLAIN_REFS, ...refs })
}

type SlackObject = Record<string, unknown>

function asRecord(value: unknown): SlackObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as SlackObject) : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null
}

function joinParts(parts: Array<string | null>, separator: string): string | null {
  const kept = parts.filter((part): part is string => part !== null && part.length > 0)
  return kept.length > 0 ? kept.join(separator) : null
}

function plain(value: unknown): string | null {
  const text = asString(value)
  return text === null ? null : unescapeEntities(text).trim()
}

function link(label: string | null, target: string | null): string | null {
  if (target === null || !WEB_TARGET.test(target)) return label ?? target
  if (label === null) return target
  return `[${escapeLinkLabel(label)}](${escapeLinkTarget(target)})`
}

// Wide enough to nest under both "- " and "1. " markers.
const LIST_INDENT_WIDTH = 4
// Slack's own ceiling. Unbounded, a one-line payload pads each item with gigabytes of spaces.
const MAX_LIST_INDENT = 8

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : 0
}

/** Renders one payload with one set of reference renderers. */
class PayloadRenderer {
  constructor(private readonly refs: SlackMarkdownRefs) {}

  mrkdwn(value: unknown): string | null {
    const text = asString(value)
    if (text === null) return null
    const rendered = textToMarkdown(text, this.refs).trim()
    return rendered.length > 0 ? rendered : null
  }

  private textObject(value: unknown): string | null {
    const object = asRecord(value)
    if (object === null) return plain(value)
    return object.type === "mrkdwn" ? this.mrkdwn(object.text) : plain(object.text)
  }

  private inlineElement(value: unknown): string | null {
    const element = asRecord(value)
    if (element === null) return null

    switch (element.type) {
      case "text": {
        const text = typeof element.text === "string" ? element.text : ""
        if (text.length === 0) return null
        const style = asRecord(element.style) ?? {}
        let rendered = text
        if (style.code === true) rendered = `\`${rendered}\``
        if (style.strike === true) rendered = `~~${rendered}~~`
        if (style.italic === true) rendered = `*${rendered}*`
        if (style.bold === true) rendered = `**${rendered}**`
        return rendered
      }
      case "link":
        return link(asString(element.text), asString(element.url))
      case "emoji": {
        const name = asString(element.name)
        return name === null ? null : `:${name}:`
      }
      case "user": {
        const id = asString(element.user_id)
        return id === null ? null : this.refs.userRef(id, null)
      }
      case "channel": {
        const id = asString(element.channel_id)
        return id === null ? null : this.refs.channelRef(id, null)
      }
      case "broadcast": {
        const range = asString(element.range)
        return range === null ? null : (BROADCASTS[range] ?? range)
      }
      default:
        return null
    }
  }

  private inlineElements(element: SlackObject): string | null {
    return joinParts(
      asArray(element.elements).map((item) => this.inlineElement(item)),
      ""
    )
  }

  private richTextElement(value: unknown): string | null {
    const element = asRecord(value)
    if (element === null) return null

    switch (element.type) {
      case "rich_text_section":
        return this.inlineElements(element)
      case "rich_text_list": {
        const ordered = element.style === "ordered"
        const pad = " ".repeat(LIST_INDENT_WIDTH * Math.min(nonNegativeInt(element.indent), MAX_LIST_INDENT))
        const first = nonNegativeInt(element.offset) + 1
        const lines: string[] = []
        for (const item of asArray(element.elements)) {
          const section = asRecord(item)
          const rendered = section === null ? null : this.inlineElements(section)
          if (rendered !== null) lines.push(`${pad}${ordered ? `${first + lines.length}. ` : "- "}${rendered}`)
        }
        return joinParts(lines, "\n")
      }
      case "rich_text_preformatted": {
        const body = this.inlineElements(element)
        return body === null ? null : `\`\`\`\n${body}\n\`\`\``
      }
      case "rich_text_quote": {
        const body = this.inlineElements(element)
        return body === null
          ? null
          : body
              .split("\n")
              .map((line) => `> ${line}`)
              .join("\n")
      }
      default:
        return null
    }
  }

  private block(value: unknown): string | null {
    const block = asRecord(value)
    if (block === null) return null

    switch (block.type) {
      case "header": {
        const heading = this.textObject(block.text)
        return heading === null ? null : `**${heading}**`
      }
      case "section":
        return joinParts(
          [
            this.textObject(block.text),
            joinParts(
              asArray(block.fields).map((field) => this.textObject(field)),
              "\n"
            ),
          ],
          "\n"
        )
      case "context":
        return joinParts(
          asArray(block.elements).map((element) =>
            asRecord(element)?.type === "image" ? null : this.textObject(element)
          ),
          " "
        )
      case "divider":
        return "---"
      case "image": {
        const url = asString(block.image_url)
        return url === null ? null : link(plain(block.alt_text) ?? this.textObject(block.title), url)
      }
      case "actions":
        return joinParts(
          asArray(block.elements).map((candidate) => {
            const element = asRecord(candidate)
            const url = element === null ? null : asString(element.url)
            return url === null || element === null ? null : link(this.textObject(element.text), url)
          }),
          " · "
        )
      case "rich_text":
        return joinParts(
          asArray(block.elements).map((element) => this.richTextElement(element)),
          "\n"
        )
      default:
        return null
    }
  }

  blocks(value: unknown): string | null {
    return joinParts(
      asArray(value).map((block) => this.block(block)),
      "\n\n"
    )
  }

  private field(value: unknown): string | null {
    const field = asRecord(value)
    if (field === null) return null
    const title = plain(field.title)
    return joinParts([title === null ? null : `**${title}:**`, this.mrkdwn(field.value)], " ")
  }

  attachment(value: unknown): string | null {
    const attachment = asRecord(value)
    if (attachment === null) return null

    const title = plain(attachment.title)
    const rendered = joinParts(
      [
        this.mrkdwn(attachment.pretext),
        link(plain(attachment.author_name), asString(attachment.author_link)),
        title === null ? null : `**${link(title, asString(attachment.title_link))}**`,
        this.mrkdwn(attachment.text),
        joinParts(
          asArray(attachment.fields).map((field) => this.field(field)),
          "\n"
        ),
        this.blocks(attachment.blocks),
        asString(attachment.image_url),
        this.mrkdwn(attachment.footer),
      ],
      "\n"
    )
    return rendered ?? this.mrkdwn(attachment.fallback)
  }
}

export type SlackPayloadResult = { markdown: string } | { error: "invalid_payload" | "no_text" }

/**
 * The markdown a Slack-shaped payload carries: top-level `text`, top-level `blocks`, then each
 * attachment, joined by a blank line. Rendered top-level blocks suppress `text`, which Slack
 * treats as the notification fallback for them. User and channel references render through
 * `refs`, as `@label`/`#label` (else the id) by default.
 */
export function slackPayloadToMarkdown(payload: unknown, refs: Partial<SlackMarkdownRefs> = {}): SlackPayloadResult {
  const body = asRecord(payload)
  if (body === null) return { error: "invalid_payload" }

  const text = body.text
  if (text !== undefined && text !== null && typeof text !== "string") return { error: "invalid_payload" }

  const renderer = new PayloadRenderer({ ...PLAIN_REFS, ...refs })
  const blocks = renderer.blocks(body.blocks)
  const markdown = joinParts(
    [
      blocks ?? renderer.mrkdwn(text),
      ...asArray(body.attachments).map((attachment) => renderer.attachment(attachment)),
    ],
    "\n\n"
  )
  return markdown === null ? { error: "no_text" } : { markdown }
}
