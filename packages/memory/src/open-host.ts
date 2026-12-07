import { HttpError, sql } from "@threahq/backend-common"
import { createStreamAccess, RecordStreamRepository, RecordUserRepository } from "@threahq/record"
import { AuthorTypes } from "@threahq/types"
import type { AIResidencyPolicy } from "@threahq/agent-runtime"
import type {
  ActorDirectory,
  CaptureTimeline,
  ContextEnrichment,
  MemoryHost,
  MemorySqlExtensions,
  PartnerView,
  StreamGate,
  WriteAuthority,
} from "./host"

export const openStreamAccess = createStreamAccess({
  streams: RecordStreamRepository,
  viewerLacksOpenReadSql: () => sql`FALSE`,
  anyUserLacksOpenReadSql: () => sql`FALSE`,
  findUsersLackingOpenRead: async () => new Set<string>(),
  extraReadLegSql: () => sql`FALSE`,
})

export const openStreamGate: StreamGate = {
  isSealed: async () => false,
  isMirror: async () => false,
  sealedStreamSql: () => sql`FALSE`,
  filterSealed: async () => [],
}

export const identityPartnerView: PartnerView = {
  findSharedTree: async () => null,
  viewMessages: async (_db, _workspaceId, _tree, messages) => messages,
}

export const emptyContextEnrichment: ContextEnrichment = {
  messageAttachmentIds: async () => [],
  loadMessageContext: async () => ({ attachments: new Map(), linkPreviews: new Map() }),
  extraThreadAnchorIds: async () => [],
  cardAnchorParentConversationId: async () => undefined,
  memoLanguage: async () => null,
  enrichWithLinkPreviews: async (_db, _workspaceId, messages) => messages,
}

export const openActorDirectory: ActorDirectory = {
  async displayNames(db, workspaceId, actors) {
    const userIds = actors.filter((actor) => actor.kind === AuthorTypes.USER).map((actor) => actor.id)
    const users = await RecordUserRepository.findByIds(db, workspaceId, userIds)
    return new Map(users.map((user) => [user.id, user.name]))
  },
  sessionProvenance: async () => null,
}

export const noCaptureTimeline: CaptureTimeline = {
  recordCaptured: async () => {},
  recordEdited: async () => {},
}

export const nullSessionSql: MemorySqlExtensions = {
  sessionStartedAtSql: () => sql`NULL::timestamptz`,
}

/** A user writes memos into the streams they can read; the open host has no bots. */
export const openWriteAuthority: WriteAuthority = {
  async assertWritable(tx, { workspaceId, streamId, principal }) {
    const readable =
      principal.kind === "user" &&
      (await openStreamAccess.checkStreamAccess(tx, streamId, workspaceId, principal.userId)) !== null
    if (!readable) throw new HttpError("Stream not found", { status: 404, code: "STREAM_NOT_FOUND" })
  },
  readOnlyCopyError: () => new HttpError("This memo is a read-only copy", { status: 403, code: "MEMO_READ_ONLY" }),
}

export const unpinnedResidency: AIResidencyPolicy = { isPinned: async () => false }

/**
 * A host with none of the product parts: the record access rule alone (public roots read by every workspace user,
 * others by members), no sessions, no timeline, nothing pinned.
 */
export const openMemoryHost: MemoryHost = {
  access: openStreamAccess,
  streams: openStreamGate,
  partner: identityPartnerView,
  context: emptyContextEnrichment,
  actors: openActorDirectory,
  captures: noCaptureTimeline,
  sql: nullSessionSql,
  writes: openWriteAuthority,
  residency: unpinnedResidency,
}
