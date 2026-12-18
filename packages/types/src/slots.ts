import type { SharedSourceStreamKind, Visibility } from "./constants"
import type { AttachmentSummary } from "./domain"
import type { ContentRange } from "./prosemirror"

export type SharedMessageSlot =
  | {
      type: "sharedMessage"
      state: "ok"
      messageId: string
      streamId: string
      authorId: string
      authorType: string
      authorName: string | null
      contentJson: unknown
      contentMarkdown: string
      editedAt: string | null
      createdAt: string
      attachments: AttachmentSummary[]
      version?: number
      currentRevision?: number
      range?: ContentRange | null
      sourceReadable?: boolean
    }
  | { type: "sharedMessage"; state: "deleted"; messageId: string; deletedAt: string }
  | { type: "sharedMessage"; state: "missing"; messageId: string }
  | {
      type: "sharedMessage"
      state: "private"
      messageId: string
      sourceStreamKind: SharedSourceStreamKind
      sourceVisibility: Visibility
    }
  | { type: "sharedMessage"; state: "truncated"; messageId: string; streamId: string }

export type Slot = SharedMessageSlot

export type SlotMap = Record<string, Slot>

export interface SharedMessageRef {
  messageId: string
  version: number | null
  range: ContentRange | null
}

export function sharedMessageSlotKey(messageId: string, version?: number | null, range?: ContentRange | null): string {
  if (version == null) return `shared:${messageId}`
  if (!range) return `shared:${messageId}@${version}`
  return `shared:${messageId}@${version}:${range.from}-${range.to}`
}

const SHARED_MESSAGE_SLOT_KEY_PATTERN = /^shared:([^@]+)(?:@(\d+)(?::(\d+)-(\d+))?)?$/

export function parseSharedMessageSlotKey(key: string): SharedMessageRef | null {
  const match = SHARED_MESSAGE_SLOT_KEY_PATTERN.exec(key)
  if (!match) return null
  const [, messageId, version, from, to] = match
  return {
    messageId,
    version: version === undefined ? null : Number(version),
    range: from === undefined || to === undefined ? null : { from: Number(from), to: Number(to) },
  }
}
