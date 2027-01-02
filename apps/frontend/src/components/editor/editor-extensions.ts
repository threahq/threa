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

import { BlockquoteExtension } from "./blockquote-extension"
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
import { DocHistory } from "./doc-history-extension"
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
  toEmoji?: (shortcode: string) => string | null
  getEmoji?: EmojiExtensionOptions["getEmoji"]
  emoticonToEmoji?: (emoticon: string) => string | null
  workspaceId?: string | null
}

interface CreateEditorExtensionsOptions extends ContentExtensionsOptions {
  placeholder: string
  commandSuggestion?: CommandOptions["suggestion"]
  commandArgsFor?: CommandArgDecorationOptions["commandArgsFor"]
  memoSearchSuggestion?: MemoSearchOptions["suggestion"]
}

interface CreateDocumentExtensionsOptions extends ContentExtensionsOptions {
  ydoc: Y.Doc
  awareness: Awareness | null
}

export function createEditorExtensions(options: CreateEditorExtensionsOptions | string) {
  const config: CreateEditorExtensionsOptions = typeof options === "string" ? { placeholder: options } : options
  return buildExtensions(config, "composer")
}

export function createDocumentExtensions({ ydoc, awareness, ...options }: CreateDocumentExtensionsOptions) {
  return [
    ...buildExtensions(options, "document"),
    YjsCollaboration.configure({ ydoc, awareness }),
    DocHistory.configure({ ydoc }),
  ]
}

type ExtensionSurface = "composer" | "document"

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
    BlockquoteExtension,
    HorizontalRule,
    CodeBlockExtension,

    ThreaTable.configure({ renderWrapper: true }),
    TableRow,
    TableHeader,
    TableCell,

    MarkdownTableInputRule,

    ThreaLink.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      shouldAutoLink: (text) => EXPLICIT_URL.test(text),
      HTMLAttributes: {
        class: "ink-link",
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

    MathExtension,

    ...composerOnly(DictationPreview, DictationChunkExtension),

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
    EmojiArtDecoration,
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
