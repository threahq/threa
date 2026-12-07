import { z } from "zod"
import {
  ATTACHMENT_SAFETY_STATUSES,
  AUTHOR_TYPES,
  CONVERSATION_STATUSES,
  KNOWLEDGE_TYPES,
  TITLE_SOURCES,
  VISIBILITY_OPTIONS,
  type Visibility,
} from "./constants"
import type { JSONContent } from "./prosemirror"

// A stream connection is one invite link to a host channel: pending until a
// partner workspace accepts it, then that partner's place in the channel. A
// channel can hold any number of them, so several workspaces can share it. The
// control plane owns the record; each region keeps a projection row per
// workspace it holds, written only from the snapshots below.

export const STREAM_CONNECTION_STATES = ["invited", "active", "revoked"] as const
export type StreamConnectionState = (typeof STREAM_CONNECTION_STATES)[number]

export const StreamConnectionStates = {
  INVITED: "invited",
  ACTIVE: "active",
  REVOKED: "revoked",
} as const satisfies Record<string, StreamConnectionState>

/** A peer is another partner in the same channel, seen from a partner's workspace. */
const STREAM_CONNECTION_ROLES = ["host", "partner", "peer"] as const
export type StreamConnectionRole = (typeof STREAM_CONNECTION_ROLES)[number]

export const StreamConnectionErrorCodes = {
  DISABLED: "STREAM_CONNECTIONS_DISABLED",
  NOT_FOUND: "STREAM_CONNECTION_NOT_FOUND",
  REVOKED: "STREAM_CONNECTION_REVOKED",
  EXPIRED: "STREAM_CONNECTION_EXPIRED",
  ALREADY_ACCEPTED: "STREAM_CONNECTION_ALREADY_ACCEPTED",
  ALREADY_CONNECTED: "STREAM_CONNECTION_ALREADY_CONNECTED",
  NOT_SHAREABLE: "STREAM_NOT_SHAREABLE",
  TOO_MANY_INVITES: "STREAM_CONNECTION_TOO_MANY_INVITES",
  /** The host's region didn't answer, so the invite can be neither shown nor accepted for now. */
  HOST_REGION_UNAVAILABLE: "STREAM_CONNECTION_HOST_REGION_UNAVAILABLE",
  /** The host refused a partner's write: the channel, message or author isn't one the partner may write as. */
  WRITE_REFUSED: "STREAM_CONNECTION_WRITE_REFUSED",
  /** The host's region didn't answer a partner's write, so it was not applied. */
  HOST_UNREACHABLE: "STREAM_CONNECTION_HOST_UNREACHABLE",
  /** A write into a shared channel's copy that can't cross to the host as sent: files, enqueueing, or a send with no client message id. */
  COPY_WRITE_UNSUPPORTED: "STREAM_CONNECTION_COPY_WRITE_UNSUPPORTED",
  /** A file the other side of a shared channel sent, refused while that share is disconnected. */
  SHARE_ENDED: "STREAM_CONNECTION_SHARE_ENDED",
} as const
export type StreamConnectionErrorCode = (typeof StreamConnectionErrorCodes)[keyof typeof StreamConnectionErrorCodes]

export const streamConnectionIdSchema = z.string().min(1).max(64)

/**
 * Control plane → region wire format: the full current state of one connection.
 * Unknown keys are dropped, so a control plane that adds a field ahead of a
 * region's deploy doesn't dead-letter the sync. A new state value is rejected,
 * so a change that adds one deploys the regions first.
 */
export const streamConnectionSnapshotSchema = z.object({
  id: streamConnectionIdSchema,
  revision: z.number().int().positive(),
  state: z.enum(STREAM_CONNECTION_STATES),
  hostWorkspaceId: z.string().min(1),
  hostWorkspaceName: z.string(),
  hostRegion: z.string().min(1),
  hostStreamId: z.string().min(1),
  /** A user of the host workspace. */
  invitedBy: z.string().min(1),
  partnerWorkspaceId: z.string().min(1).nullable(),
  partnerWorkspaceName: z.string().nullable(),
  partnerRegion: z.string().min(1).nullable(),
  partnerVisibility: z.enum(VISIBILITY_OPTIONS).nullable(),
  /** A user of the partner workspace. */
  acceptedBy: z.string().min(1).nullable(),
  /** The channel's other partners, each holding a peer row for this connection. Empty while the invite is pending. */
  peerWorkspaceIds: z.array(z.string().min(1)),
  expiresAt: z.iso.datetime(),
  /** Absent from a control plane that predates workspace icons. */
  hostWorkspaceIconKey: z.string().nullable().default(null),
  partnerWorkspaceIconKey: z.string().nullable().default(null),
})
export type StreamConnectionSnapshot = z.infer<typeof streamConnectionSnapshotSchema>

/**
 * Region → control plane: the host channel as it stands now. The control plane
 * keeps no copy of the channel's name, so a rename shows on the invite page.
 */
export const streamConnectionChannelSchema = z.object({
  shareable: z.boolean(),
  slug: z.string().nullable(),
  displayName: z.string().nullable(),
})
export type StreamConnectionChannel = z.infer<typeof streamConnectionChannelSchema>

/** A workspace a channel is actively shared with: the host's partners on the host, the host on a partner. */
export interface ConnectedWorkspace {
  id: string
  name: string
  iconKey: string | null
}

/** One side's view of a connection, as the regional API returns it. */
export interface StreamConnection {
  id: string
  role: StreamConnectionRole
  state: StreamConnectionState
  /** Orders updates to this row: a higher revision is newer. */
  revision: number
  /** The host channel's id. Only the host's row names a stream of its own workspace. */
  streamId: string
  remoteWorkspaceId: string | null
  remoteWorkspaceName: string | null
  remoteWorkspaceIconKey: string | null
  /** The partner admin's choice at accept. Null until accepted. */
  partnerVisibility: Visibility | null
  /** Who minted the link. Only on the host's row, since the id names a user of the host workspace. */
  invitedBy: string | null
  /** Who accepted. Only on the partner's row, since the id names a user of the partner workspace. */
  acceptedBy: string | null
  /** The invite link's deadline. Only meaningful while the state is invited. */
  expiresAt: string
}

export interface CreateStreamConnectionInviteResponse {
  connection: StreamConnection
  /** The plaintext invite token. Returned once, at creation. */
  token: string
}

export interface ListStreamConnectionsResponse {
  connections: StreamConnection[]
}

export interface StreamConnectionResponse {
  connection: StreamConnection
}

/** Socket event `stream_connection:updated`: a row of this workspace changed. */
export interface StreamConnectionUpdatedPayload {
  workspaceId: string
  streamId: string
  connection: StreamConnection
}

export const streamConnectionTokenSchema = z.string().min(1).max(200)

export const acceptStreamConnectionSchema = z
  .object({
    token: streamConnectionTokenSchema,
    visibility: z.enum(VISIBILITY_OPTIONS),
  })
  .strict()
export type AcceptStreamConnectionInput = z.infer<typeof acceptStreamConnectionSchema>

interface StreamConnectionLookupBase {
  hostWorkspaceId: string
  hostWorkspaceName: string
  hostWorkspaceIconKey: string | null
  /** Where the host's data lives. Accepting agrees to the partner's copy being served from there too. */
  hostRegion: string
  streamDisplayName: string | null
  streamSlug: string | null
}

interface StreamConnectionLookupPartner {
  workspaceId: string
  workspaceName: string
  workspaceIconKey: string | null
}

/**
 * What the invite page shows. A revoked or expired invite is an error, never a
 * lookup result, and so is a used one unless the viewer belongs to the partner.
 */
export type StreamConnectionLookupResponse =
  | (StreamConnectionLookupBase & {
      state: typeof StreamConnectionStates.INVITED
      partnerWorkspaceId: null
      partnerWorkspaceName: null
      partnerWorkspaceIconKey: null
      /** Workspaces already in the channel, who will see what the accepting workspace's members post. */
      partners: StreamConnectionLookupPartner[]
    })
  | (StreamConnectionLookupBase & {
      state: typeof StreamConnectionStates.ACTIVE
      partnerWorkspaceId: string
      partnerWorkspaceName: string
      partnerWorkspaceIconKey: string | null
    })

// The bridge: how a partner's region reads a shared channel from the host's
// region. The partner calls the host workspace's API path with the bridge key,
// naming itself in this header, which must match the connection's partner.
export const BRIDGE_WORKSPACE_HEADER = "X-Threa-Bridge-Workspace"

/** A stream event sequence, as a decimal string. */
const bridgeSequenceSchema = z.string().regex(/^\d+$/)

const bridgeContentSchema = z.custom<JSONContent>(
  (value) => typeof value === "object" && value !== null && (value as { type?: unknown }).type === "doc"
)

const bridgeContentNodeSchema: z.ZodType<JSONContent> = z.lazy(() =>
  z.object({
    type: z.string(),
    attrs: z.record(z.string(), z.unknown()).optional(),
    content: z.array(bridgeContentNodeSchema).optional(),
    marks: z.array(z.object({ type: z.string(), attrs: z.record(z.string(), z.unknown()).optional() })).optional(),
    text: z.string().optional(),
  })
)

/** A partner's document, checked node by node so the host only judges which nodes it carries, never their shape. */
const bridgeWriteContentSchema = bridgeContentNodeSchema.refine((doc) => doc.type === "doc")

/** One stream of the shared tree: the channel, or a thread anchored on one of the tree's messages. */
export const bridgeStreamSchema = z.object({
  id: z.string().min(1),
  parentStreamId: z.string().min(1).nullable(),
  parentAnchorId: z.string().min(1).nullable(),
  slug: z.string().nullable(),
  displayName: z.string().nullable(),
  description: z.string().nullable(),
  descriptionJson: bridgeContentSchema.nullable(),
  archivedAt: z.iso.datetime().nullable(),
  /** The stream's latest event sequence. A partner whose cursor is here has read everything. */
  head: bridgeSequenceSchema,
})
export type BridgeStream = z.infer<typeof bridgeStreamSchema>

export const bridgeManifestSchema = z.object({ streams: z.array(bridgeStreamSchema) })
export type BridgeManifest = z.infer<typeof bridgeManifestSchema>

export const bridgeAttachmentSchema = z.object({
  id: z.string().regex(/^attach_[0-9A-Za-z]+$/),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  safetyStatus: z.enum(ATTACHMENT_SAFETY_STATUSES),
  /** Pixel dimensions of an image. Absent from a host that predates them. */
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
})
export type BridgeAttachment = z.infer<typeof bridgeAttachmentSchema>

/** Whether a partner can fetch a host attachment's bytes yet, and where from. */
export const bridgeAttachmentResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), url: z.string().min(1) }),
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("blocked") }),
  z.object({ status: z.literal("failed") }),
])
export type BridgeAttachmentResponse = z.infer<typeof bridgeAttachmentResponseSchema>

/** A message's current state. */
export const bridgeMessageSchema = z.object({
  id: z.string().min(1),
  streamId: z.string().min(1),
  authorId: z.string().min(1),
  authorType: z.enum(AUTHOR_TYPES),
  contentJson: bridgeContentSchema,
  contentMarkdown: z.string(),
  /** Emoji to the ids of the users who reacted with it. */
  reactions: z.record(z.string(), z.array(z.string())),
  revision: z.number().int().positive(),
  editedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  attachments: z.array(bridgeAttachmentSchema),
  /** Set only on a message written by one of the caller's own users, so it can match it to the send it made. */
  clientMessageId: z.string().nullable().default(null),
})
export type BridgeMessage = z.infer<typeof bridgeMessageSchema>

/** A host user who wrote or reacted in the shared tree, as the partner shows them. */
export const bridgeUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  slug: z.string().min(1),
})
export type BridgeUser = z.infer<typeof bridgeUserSchema>

/**
 * What a partner's write carries about one of its own users. The host keeps a
 * copy under this id, so it must be a user id: a persona or bot id would put
 * a row in the host's users that isn't one.
 */
export const bridgeWriteUserSchema = bridgeUserSchema.extend({ id: z.string().regex(/^usr_/) })
export type BridgeWriteUser = z.infer<typeof bridgeWriteUserSchema>

/** A file a partner's member sent with a message. The host keeps its own copy under the same id, fetched from the partner. */
export const bridgeWriteAttachmentSchema = bridgeAttachmentSchema.omit({ safetyStatus: true })
export type BridgeWriteAttachment = z.infer<typeof bridgeWriteAttachmentSchema>

/** A partner's message into a shared stream, written as one of its users. `users` names the partner users its content mentions. */
export const bridgeSendMessageSchema = z.object({
  author: bridgeWriteUserSchema,
  users: z.array(bridgeWriteUserSchema),
  clientMessageId: z.string().min(1),
  contentJson: bridgeWriteContentSchema,
  /** Absent from a partner that predates files. */
  attachments: z.array(bridgeWriteAttachmentSchema).default([]),
})
export type BridgeSendMessage = z.infer<typeof bridgeSendMessageSchema>

export const bridgeSendMessageResponseSchema = z.object({ messageId: z.string().min(1) })
export type BridgeSendMessageResponse = z.infer<typeof bridgeSendMessageResponseSchema>

export const bridgeEditMessageSchema = z.object({
  author: bridgeWriteUserSchema,
  users: z.array(bridgeWriteUserSchema),
  contentJson: bridgeWriteContentSchema,
})
export type BridgeEditMessage = z.infer<typeof bridgeEditMessageSchema>

/** The emoji is in the path. */
export const bridgeAddReactionSchema = z.object({ author: bridgeWriteUserSchema })
export type BridgeAddReaction = z.infer<typeof bridgeAddReactionSchema>

/** A delete names its author in the query, since a DELETE carries no body. */
export const bridgeDeleteMessageQuerySchema = z.object({ authorId: z.string().regex(/^usr_/) })
export const bridgeRemoveReactionQuerySchema = z.object({ authorId: z.string().regex(/^usr_/) })

export const BRIDGE_PROFILES_MAX_IDS = 500

/** The users whose current profiles one side asks the other for: its copies of the other side's users. */
export const bridgeProfilesRequestSchema = z.object({
  userIds: z.array(z.string().regex(/^usr_/)).min(1).max(BRIDGE_PROFILES_MAX_IDS),
})
export type BridgeProfilesRequest = z.infer<typeof bridgeProfilesRequestSchema>

/**
 * A user's current name and avatar. `avatar` is the upload's timestamp, the
 * last segment of its avatar key, from which the asker fetches the image
 * files; null when the user has none.
 */
export const bridgeProfileSchema = z.object({
  id: z.string().regex(/^usr_/),
  name: z.string(),
  avatar: z.string().regex(/^\d+$/).nullable(),
})
export type BridgeProfile = z.infer<typeof bridgeProfileSchema>

/** The asked-for users who still wrote or reacted in what the connection shares. The rest are left out. */
export const bridgeProfilesSchema = z.object({ users: z.array(bridgeProfileSchema) })
export type BridgeProfiles = z.infer<typeof bridgeProfilesSchema>

export const BRIDGE_MEMOS_MAX_IDS = 25

/**
 * The memos the host captured from the shared tree while it was shared. A
 * memo's card version moves on every edit, so a partner fetches only the ids
 * whose version it does not hold and drops the copies no longer listed.
 */
export const bridgeMemoIndexSchema = z.object({
  memos: z.array(z.object({ id: z.string().regex(/^memo_/), cardVersion: z.number().int() })),
})
export type BridgeMemoIndex = z.infer<typeof bridgeMemoIndexSchema>

export const bridgeMemosRequestSchema = z.object({
  memoIds: z
    .array(z.string().regex(/^memo_/))
    .min(1)
    .max(BRIDGE_MEMOS_MAX_IDS),
})
export type BridgeMemosRequest = z.infer<typeof bridgeMemosRequestSchema>

/**
 * A memo as the partner keeps it, with the host's embedding so the partner
 * spends no AI on it. `streamId` and `participantIds` are read when the memo is
 * fetched: `cardVersion` moves only on the memo's own edits, so a copy keeps
 * them as they were at its last fetch.
 */
export const bridgeMemoSchema = z.object({
  id: z.string().regex(/^memo_/),
  conversationId: z.string().min(1),
  /** The stream of the shared tree the memo's conversation is in. */
  streamId: z.string().min(1),
  title: z.string(),
  abstract: z.string(),
  keyPoints: z.array(z.string()),
  sourceMessageIds: z.array(z.string()),
  participantIds: z.array(z.string()),
  knowledgeType: z.enum(KNOWLEDGE_TYPES),
  tags: z.array(z.string()),
  version: z.number().int(),
  cardVersion: z.number().int(),
  embedding: z.array(z.number()).min(1),
  createdAt: z.string().datetime(),
  /** When the memo's source messages were posted; null from a host that predates the span. */
  earliestSourceAt: z.string().datetime().nullable().default(null),
  latestSourceAt: z.string().datetime().nullable().default(null),
})
export type BridgeMemo = z.infer<typeof bridgeMemoSchema>

/** The asked-for memos the index still lists. The rest are left out. */
export const bridgeMemosSchema = z.object({ memos: z.array(bridgeMemoSchema) })
export type BridgeMemos = z.infer<typeof bridgeMemosSchema>

export const BRIDGE_CONVERSATIONS_MAX_IDS = 25

/**
 * The conversations in the shared tree. A conversation's version moves on
 * every change the partner copies, so a partner fetches only the ids whose
 * version it does not hold.
 */
export const bridgeConversationIndexSchema = z.object({
  conversations: z.array(z.object({ id: z.string().regex(/^conv_/), version: z.number().int() })),
})
export type BridgeConversationIndex = z.infer<typeof bridgeConversationIndexSchema>

export const bridgeConversationsRequestSchema = z.object({
  conversationIds: z
    .array(z.string().regex(/^conv_/))
    .min(1)
    .max(BRIDGE_CONVERSATIONS_MAX_IDS),
})
export type BridgeConversationsRequest = z.infer<typeof bridgeConversationsRequestSchema>

/**
 * A conversation as the partner keeps it. `topicSummary` and `summary` are
 * null unless the host wrote them while sharing the channel, read the way the
 * partner reads it. The message ids are the ones in the shared tree.
 */
export const bridgeConversationSchema = z.object({
  id: z.string().regex(/^conv_/),
  /** The stream of the shared tree the conversation is in. */
  streamId: z.string().min(1),
  topicSummary: z.string().nullable(),
  topicSummarySource: z.enum(TITLE_SOURCES).nullable(),
  topicSummaryRevision: z.number().int(),
  summary: z.string().nullable(),
  status: z.enum(CONVERSATION_STATUSES),
  messageIds: z.array(z.string()),
  secondaryMessageIds: z.array(z.string()),
  participantIds: z.array(z.string()),
  completenessScore: z.number().int(),
  confidence: z.number(),
  version: z.number().int(),
  lastActivityAt: z.string().datetime(),
  createdAt: z.string().datetime(),
})
export type BridgeConversation = z.infer<typeof bridgeConversationSchema>

/** The asked-for conversations the index still lists. The rest are left out. */
export const bridgeConversationsSchema = z.object({ conversations: z.array(bridgeConversationSchema) })
export type BridgeConversations = z.infer<typeof bridgeConversationsSchema>

/** A host custom persona or bot that wrote or reacted in the shared tree, as the partner shows it. */
export const bridgeActorSchema = z.object({
  id: z.string().regex(/^(persona|bot)_/),
  name: z.string(),
  avatarEmoji: z.string().nullable(),
})
export type BridgeActor = z.infer<typeof bridgeActorSchema>

/** What a partner applies: a message to upsert, or one to drop because it was deleted or left the shared tree. */
export const bridgeChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), message: bridgeMessageSchema }),
  z.object({ kind: z.literal("message_removed"), messageId: z.string().min(1) }),
])
export type BridgeChange = z.infer<typeof bridgeChangeSchema>

/**
 * A page of one stream's changes after a cursor. The cursor moves past every
 * event read, including the ones the host keeps to itself, so a page can hold
 * fewer changes than events.
 */
export const bridgeEventsSchema = z.object({
  changes: z.array(bridgeChangeSchema),
  /** Every user the changes name as an author or reactor. */
  users: z.array(bridgeUserSchema),
  /** Every custom persona and bot the changes name as an author or reactor. Absent from a host that predates it. */
  actors: z.array(bridgeActorSchema).default([]),
  cursor: bridgeSequenceSchema,
  hasMore: z.boolean(),
})
export type BridgeEvents = z.infer<typeof bridgeEventsSchema>
