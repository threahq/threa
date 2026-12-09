import type { AttachmentSummary, ContextBag, ContextIntent, ContextRef, ContextRefKind } from "@threahq/types"
import type { Querier } from "../../../db"
import type { LinkPreview } from "../../link-previews"

export interface StoredContextBag extends ContextBag {
  id: string
  workspaceId: string
  streamId: string
  createdBy: string
  lastRendered: LastRenderedSnapshot | null
  createdAt: Date
  updatedAt: Date
}

export interface SummaryInput {
  messageId: string
  contentFingerprint: string
  editedAt: string | null
  deleted: boolean
}

export interface LastRenderedSnapshot {
  renderedAt: string
  items: SummaryInput[]
  tailMessageId: string | null
}

export interface RenderableMessage {
  messageId: string
  authorId: string
  authorName: string
  contentMarkdown: string
  createdAt: string
  editedAt: string | null
  sequence: bigint
  attachments?: AttachmentSummary[]
  linkPreviews?: LinkPreview[]
}

export interface ResolvedRef {
  ref: ContextRef
  sourceStreamId: string
  items: RenderableMessage[]
  inputs: SummaryInput[]
  fingerprint: string
  tailMessageId: string | null
  focalMessageId: string | null
  viewport: { visibleMessageIds: string[]; capturedAt: string } | null
}

export interface ResolverFetchOptions {
  intent: ContextIntent
}

export interface Resolver<TRef extends ContextRef = ContextRef> {
  readonly kind: TRef["kind"]
  canonicalKey(ref: TRef): string
  assertAccess(db: Querier, ref: TRef, userId: string, workspaceId: string): Promise<void>
  fetch(db: Querier, workspaceId: string, ref: TRef, options?: ResolverFetchOptions): Promise<Omit<ResolvedRef, "ref">>
}

export interface IntentConfig {
  intent: ContextIntent
  inlineCharThreshold: number
  systemPreamble: string
  supportedKinds: readonly ContextRefKind[]
}
