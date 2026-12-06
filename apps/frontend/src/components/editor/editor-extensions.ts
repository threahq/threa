import { type AnyExtension } from "@tiptap/core"
import Document from "@tiptap/extension-document"
import Paragraph from "@tiptap/extension-paragraph"
import Text from "@tiptap/extension-text"
import HardBreak from "@tiptap/extension-hard-break"
import History from "@tiptap/extension-history"
import Gapcursor from "@tiptap/extension-gapcursor"
import Placeholder from "@tiptap/extension-placeholder"

import { BlockIdAttribute, TaskList, ThreaHeading, ThreaLink, ThreaTable } from "@threahq/prosemirror/schema"
import { TaskItemExtension } from "./task-list-extension"
import { AtomAwareBold, AtomAwareItalic, AtomAwareStrike, AtomAwareCode } from "./atom-aware-marks"

import Blockquote from "@tiptap/extension-blockquote"
import BulletList from "@tiptap/extension-bullet-list"
import OrderedList from "@tiptap/extension-ordered-list"
import ListItem from "@tiptap/extension-list-item"
import { CodeBlockExtension } from "./code-block-extension"
import { TableRow } from "@tiptap/extension-table/row"
import { TableHeader } from "@tiptap/extension-table/header"
import { TableCell } from "@tiptap/extension-table/cell"
import { MarkdownTableInputRule } from "./markdown-table-input-rule"
import { BlockIdClipboard } from "./block-id-clipboard"
import { DocBlockLanding } from "./doc-block-landing-extension"
import { MediaLineBreaks, MediaRows } from "./media-rows-extension"

import { MentionExtension, type MentionOptions } from "./triggers/mention-extension"
import { ChannelExtension, type ChannelOptions } from "./triggers/channel-extension"
import { CommandExtension, type CommandOptions } from "./triggers/command-extension"
import { CommandArgDecoration, type CommandArgDecorationOptions } from "./triggers/command-arg-decoration"
import { EmojiExtension, type EmojiExtensionOptions } from "./triggers/emoji-extension"
import { EmojiArtDecoration, EmojiGlyphExtension } from "./emoji-glyph-extension"
import { AttachmentReferenceExtension } from "./attachment-reference-extension"
import HorizontalRule from "@tiptap/extension-horizontal-rule"
import { QuoteReplyExtension } from "./quote-reply-extension"
import { AgentBlockExtension } from "./agent-block-extension"
import { SharedMessageExtension } from "./shared-message-extension"
import { MemoEmbedExtension } from "./memo-embed-extension"
import { DocEmbedExtension } from "./doc-embed-extension"
import { InAppLinkExtension } from "./in-app-link-extension"
import { ExternalLinkIconDecoration } from "./external-link-icon-extension"
import { GiphyEmbedExtension } from "./giphy-embed-extension"
import { EmoticonExtension } from "./triggers/emoticon-extension"
import { MemoSearchExtension, type MemoSearchOptions } from "./triggers/memo-search-extension"
import { DocSearchExtension, type DocSearchOptions } from "./triggers/doc-search-extension"
import { DocCreateExtension, type DocCreateOptions } from "./triggers/doc-create-extension"
import { DictationPreview } from "./dictation-preview-extension"
import { MathExtension } from "./math-extension"
import { DictationChunkExtension } from "./dictation-chunk-extension"
import { ComposerPillDragExtension } from "./composer-pill-drag-extension"
import { AndroidSpellcheckKeyboard } from "./android-spellcheck-keyboard"
import { YjsCollaboration } from "./yjs-extension"
import type * as Y from "yjs"
import type { Awareness } from "y-protocols/awareness"

const EXPLICIT_URL = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|mailto:)|^[^\s@/:]+@[^\s@/:]+$/i

interface ContentExtensionsOptions {
  placeholder?: string
  mentionSuggestion?: MentionOptions["suggestion"]
  channelSuggestion?: ChannelOptions["suggestion"]
  emojiSuggestion?: EmojiExtensionOptions["suggestion"]
  docSearchSuggestion?: DocSearchOptions["suggestion"]
  docCreate?: DocCreateOptions
  /** Look up emoji by shortcode - used for input rule auto-convert */
  toEmoji?: (shortcode: string) => string | null
  /** Full entry by shortcode - a custom emoji inserts as an atom */
  getEmoji?: EmojiExtensionOptions["getEmoji"]
  /** Look up the emoji a typed emoticon converts to (`useEmoticonConversion`). */
  emoticonToEmoji?: (emoticon: string) => string | null
  /** The workspace serving link favicons and emoji images; without one links show bundled marks and the globe, and emoji their character. */
  workspaceId?: string | null
}

interface CreateEditorExtensionsOptions extends ContentExtensionsOptions {
  placeholder: string
  commandSuggestion?: CommandOptions["suggestion"]
  /** Arguments of a composer command, drawn as chips beside its own (view-only). */
  commandArgsFor?: CommandArgDecorationOptions["commandArgsFor"]
  memoSearchSuggestion?: MemoSearchOptions["suggestion"]
}

interface CreateDocumentExtensionsOptions extends ContentExtensionsOptions {
  ydoc: Y.Doc
  awareness: Awareness | null
}

/**
 * Creates editor extensions for Linear-style rich text editing.
 *
 * Features:
 * - Inline marks: **bold**, *italic*, ~~strike~~, `code` with markdown input rules
 * - Block formatting: lists, code blocks, blockquotes, headings
 * - Atom nodes: @mentions, #channels, /commands, :emoji:, attachments
 *
 * Markdown syntax converts to styled text as you type (e.g., **text** becomes bold).
 */
export function createEditorExtensions(options: CreateEditorExtensionsOptions | string) {
  // Support legacy string-only signature
  const config: CreateEditorExtensionsOptions = typeof options === "string" ? { placeholder: options } : options
  return buildExtensions(config, "composer")
}

/** A collaborative document editor: the shared content extensions without composer tooling, bound to a Yjs fragment that also owns undo. */
export function createDocumentExtensions({ ydoc, awareness, ...options }: CreateDocumentExtensionsOptions) {
  return [...buildExtensions(options, "document"), YjsCollaboration.configure({ ydoc, awareness })]
}

type ExtensionSurface = "composer" | "document"

// One list so the composer keeps its extension order (plugin and keymap precedence follow it).
function buildExtensions(config: Partial<CreateEditorExtensionsOptions>, surface: ExtensionSurface): AnyExtension[] {
  const composerOnly = (...extensions: AnyExtension[]) => (surface === "composer" ? extensions : [])
  const documentOnly = (...extensions: AnyExtension[]) => (surface === "document" ? extensions : [])

  const extensions: AnyExtension[] = [
    Document,
    Paragraph,
    Text,
    HardBreak,
    ...composerOnly(History),
    Gapcursor,

    Placeholder.configure({
      placeholder: config.placeholder ?? "",
      emptyEditorClass: "is-editor-empty",
    }),

    AtomAwareBold,
    AtomAwareItalic,
    AtomAwareStrike,
    AtomAwareCode,

    ThreaHeading,
    BulletList,
    OrderedList,
    ListItem,
    TaskList,
    TaskItemExtension,
    Blockquote,
    HorizontalRule,
    CodeBlockExtension,

    // GFM tables. Default cell content (`block+`) is intentionally kept so
    // pasting a table whose cells contain inline marks or hard breaks works
    // — the markdown serializer flattens those to a single line of pipes.
    // `renderWrapper: true` emits the standard `<div class="tableWrapper">`
    // around the table so the composer can scroll wide tables horizontally
    // on narrow viewports, matching how the timeline displays them.
    ThreaTable.configure({ renderWrapper: true }),
    TableRow,
    TableHeader,
    TableCell,

    // Type-to-create: pressing Enter after `| h |\n| --- |` converts the
    // pipe-row paragraphs to a real table node.
    MarkdownTableInputRule,

    ThreaLink.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      // Only text written as a URL autolinks: any dotted word passes linkify (`CLAUDE.md` is a Moldovan domain).
      shouldAutoLink: (text) => EXPLICIT_URL.test(text),
      HTMLAttributes: {
        class: "text-primary underline underline-offset-2 hover:text-primary/80",
      },
    }),

    ExternalLinkIconDecoration.configure({ workspaceId: config.workspaceId ?? null }),

    AttachmentReferenceExtension,

    QuoteReplyExtension,
    AgentBlockExtension,

    SharedMessageExtension,

    MemoEmbedExtension,
    DocEmbedExtension,

    InAppLinkExtension,

    GiphyEmbedExtension,

    ComposerPillDragExtension,

    // An equation is a node, like a code block: KaTeX in the composer, `$…$` on
    // the wire, and a tap opens its TeX rather than raw delimiters.
    MathExtension,

    ...composerOnly(
      // Live dictation hypothesis ghost (inert unless actively dictating)
      DictationPreview,
      // Tracks ranges of polished dictation chunks so the session toggle can
      // swap them back to raw transcript; inert unless chunks are added.
      DictationChunkExtension
    ),

    // Schema nodes stay mounted even when their picker is disabled. Their
    // extensions provide inert default suggestions, so every RichEditor parses
    // the same document shape and the preview audit can inspect one factory call.
    config.mentionSuggestion ? MentionExtension.configure({ suggestion: config.mentionSuggestion }) : MentionExtension,
    config.channelSuggestion ? ChannelExtension.configure({ suggestion: config.channelSuggestion }) : ChannelExtension,
    config.commandSuggestion ? CommandExtension.configure({ suggestion: config.commandSuggestion }) : CommandExtension,
    ...composerOnly(
      config.commandArgsFor
        ? CommandArgDecoration.configure({ commandArgsFor: config.commandArgsFor })
        : CommandArgDecoration
    ),
    config.emojiSuggestion && config.toEmoji
      ? EmojiExtension.configure({
          suggestion: config.emojiSuggestion,
          toEmoji: config.toEmoji,
          getEmoji: config.getEmoji ?? (() => undefined),
        })
      : EmojiExtension,
    config.emoticonToEmoji ? EmoticonExtension.configure({ toEmoji: config.emoticonToEmoji }) : EmoticonExtension,
    ...composerOnly(EmojiGlyphExtension.configure({ toEmoji: config.toEmoji ?? (() => null) })),
    EmojiArtDecoration.configure({ workspaceId: config.workspaceId ?? null }),
    ...composerOnly(
      config.memoSearchSuggestion
        ? MemoSearchExtension.configure({ suggestion: config.memoSearchSuggestion })
        : MemoSearchExtension
    ),
    config.docSearchSuggestion
      ? DocSearchExtension.configure({ suggestion: config.docSearchSuggestion })
      : DocSearchExtension,
    config.docCreate ? DocCreateExtension.configure(config.docCreate) : DocCreateExtension,

    BlockIdAttribute,
    ...documentOnly(BlockIdClipboard, DocBlockLanding, MediaRows),
    ...composerOnly(MediaLineBreaks),

    AndroidSpellcheckKeyboard,
  ]

  return extensions
}
