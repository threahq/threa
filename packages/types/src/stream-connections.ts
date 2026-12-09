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

export const STREAM_CONNECTION_STATES = ["invited", "active", "revoked"] as const
export type StreamConnectionState = (typeof STREAM_CONNECTION_STATES)[number]

export const StreamConnectionStates = {
  INVITED: "invited",
  ACTIVE: "active",
  REVOKED: "revoked",
} as const satisfies Record<string, StreamConnectionState>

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
  HOST_REGION_UNAVAILABLE: "STREAM_CONNECTION_HOST_REGION_UNAVAILABLE",
  WRITE_REFUSED: "STREAM_CONNECTION_WRITE_REFUSED",
  HOST_UNREACHABLE: "STREAM_CONNECTION_HOST_UNREACHABLE",
  COPY_WRITE_UNSUPPORTED: "STREAM_CONNECTION_COPY_WRITE_UNSUPPORTED",
  SHARE_ENDED: "STREAM_CONNECTION_SHARE_ENDED",
} as const
export type StreamConnectionErrorCode = (typeof StreamConnectionErrorCodes)[keyof typeof StreamConnectionErrorCodes]

export const streamConnectionIdSchema = z.string().min(1).max(64)

export const streamConnectionSnapshotSchema = z.object({
  id: streamConnectionIdSchema,
  revision: z.number().int().positive(),
  state: z.enum(STREAM_CONNECTION_STATES),
  hostWorkspaceId: z.string().min(1),
  hostWorkspaceName: z.string(),
  hostRegion: z.string().min(1),
  hostStreamId: z.string().min(1),
  invitedBy: z.string().min(1),
  partnerWorkspaceId: z.string().min(1).nullable(),
  partnerWorkspaceName: z.string().nullable(),
  partnerRegion: z.string().min(1).nullable(),
  partnerVisibility: z.enum(VISIBILITY_OPTIONS).nullable(),
  acceptedBy: z.string().min(1).nullable(),
  peerWorkspaceIds: z.array(z.string().min(1)),
  expiresAt: z.iso.datetime(),
  hostWorkspaceIconKey: z.string().nullable().default(null),
  partnerWorkspaceIconKey: z.string().nullable().default(null),
})
export type StreamConnectionSnapshot = z.infer<typeof streamConnectionSnapshotSchema>

export const streamConnectionChannelSchema = z.object({
  shareable: z.boolean(),
  slug: z.string().nullable(),
  displayName: z.string().nullable(),
})
export type StreamConnectionChannel = z.infer<typeof streamConnectionChannelSchema>

export interface ConnectedWorkspace {
  id: string
  name: string
  iconKey: string | null
}

export interface StreamConnection {
  id: string
  role: StreamConnectionRole
  state: StreamConnectionState
  revision: number
  streamId: string
  remoteWorkspaceId: string | null
  remoteWorkspaceName: string | null
  remoteWorkspaceIconKey: string | null
  partnerVisibility: Visibility | null
  invitedBy: string | null
  acceptedBy: string | null
  expiresAt: string
}

export interface CreateStreamConnectionInviteResponse {
  connection: StreamConnection
  token: string
}

export interface ListStreamConnectionsResponse {
  connections: StreamConnection[]
}

export interface StreamConnectionResponse {
  connection: StreamConnection
}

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
  hostRegion: string
  streamDisplayName: string | null
  streamSlug: string | null
}

interface StreamConnectionLookupPartner {
  workspaceId: string
  workspaceName: string
  workspaceIconKey: string | null
}

export type StreamConnectionLookupResponse =
  | (StreamConnectionLookupBase & {
      state: typeof StreamConnectionStates.INVITED
      partnerWorkspaceId: null
      partnerWorkspaceName: null
      partnerWorkspaceIconKey: null
      partners: StreamConnectionLookupPartner[]
    })
  | (StreamConnectionLookupBase & {
      state: typeof StreamConnectionStates.ACTIVE
      partnerWorkspaceId: string
      partnerWorkspaceName: string
      partnerWorkspaceIconKey: string | null
    })

export const BRIDGE_WORKSPACE_HEADER = "X-Threa-Bridge-Workspace"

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

const bridgeWriteContentSchema = bridgeContentNodeSchema.refine((doc) => doc.type === "doc")

export const bridgeStreamSchema = z.object({
  id: z.string().min(1),
  parentStreamId: z.string().min(1).nullable(),
  parentAnchorId: z.string().min(1).nullable(),
  slug: z.string().nullable(),
  displayName: z.string().nullable(),
  description: z.string().nullable(),
  descriptionJson: bridgeContentSchema.nullable(),
  archivedAt: z.iso.datetime().nullable(),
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
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
})
export type BridgeAttachment = z.infer<typeof bridgeAttachmentSchema>

export const bridgeAttachmentResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), url: z.string().min(1) }),
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("blocked") }),
  z.object({ status: z.literal("failed") }),
])
export type BridgeAttachmentResponse = z.infer<typeof bridgeAttachmentResponseSchema>

export const bridgeMessageSchema = z.object({
  id: z.string().min(1),
  streamId: z.string().min(1),
  authorId: z.string().min(1),
  authorType: z.enum(AUTHOR_TYPES),
  contentJson: bridgeContentSchema,
  contentMarkdown: z.string(),
  reactions: z.record(z.string(), z.array(z.string())),
  revision: z.number().int().positive(),
  editedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  attachments: z.array(bridgeAttachmentSchema),
  clientMessageId: z.string().nullable().default(null),
})
export type BridgeMessage = z.infer<typeof bridgeMessageSchema>

export const bridgeUserSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  slug: z.string().min(1),
})
export type BridgeUser = z.infer<typeof bridgeUserSchema>

export const bridgeWriteUserSchema = bridgeUserSchema.extend({ id: z.string().regex(/^usr_/) })
export type BridgeWriteUser = z.infer<typeof bridgeWriteUserSchema>

export const bridgeWriteAttachmentSchema = bridgeAttachmentSchema.omit({ safetyStatus: true })
export type BridgeWriteAttachment = z.infer<typeof bridgeWriteAttachmentSchema>

export const bridgeSendMessageSchema = z.object({
  author: bridgeWriteUserSchema,
  users: z.array(bridgeWriteUserSchema),
  clientMessageId: z.string().min(1),
  contentJson: bridgeWriteContentSchema,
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

export const bridgeAddReactionSchema = z.object({ author: bridgeWriteUserSchema })
export type BridgeAddReaction = z.infer<typeof bridgeAddReactionSchema>

export const bridgeDeleteMessageQuerySchema = z.object({ authorId: z.string().regex(/^usr_/) })
export const bridgeRemoveReactionQuerySchema = z.object({ authorId: z.string().regex(/^usr_/) })

export const BRIDGE_PROFILES_MAX_IDS = 500

export const bridgeProfilesRequestSchema = z.object({
  userIds: z.array(z.string().regex(/^usr_/)).min(1).max(BRIDGE_PROFILES_MAX_IDS),
})
export type BridgeProfilesRequest = z.infer<typeof bridgeProfilesRequestSchema>

export const bridgeProfileSchema = z.object({
  id: z.string().regex(/^usr_/),
  name: z.string(),
  avatar: z.string().regex(/^\d+$/).nullable(),
})
export type BridgeProfile = z.infer<typeof bridgeProfileSchema>

export const bridgeProfilesSchema = z.object({ users: z.array(bridgeProfileSchema) })
export type BridgeProfiles = z.infer<typeof bridgeProfilesSchema>

export const BRIDGE_MEMOS_MAX_IDS = 25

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

export const bridgeMemoSchema = z.object({
  id: z.string().regex(/^memo_/),
  conversationId: z.string().min(1),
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
  earliestSourceAt: z.string().datetime().nullable().default(null),
  latestSourceAt: z.string().datetime().nullable().default(null),
})
export type BridgeMemo = z.infer<typeof bridgeMemoSchema>

export const bridgeMemosSchema = z.object({ memos: z.array(bridgeMemoSchema) })
export type BridgeMemos = z.infer<typeof bridgeMemosSchema>

export const BRIDGE_CONVERSATIONS_MAX_IDS = 25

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

export const bridgeConversationSchema = z.object({
  id: z.string().regex(/^conv_/),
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

export const bridgeConversationsSchema = z.object({ conversations: z.array(bridgeConversationSchema) })
export type BridgeConversations = z.infer<typeof bridgeConversationsSchema>

export const bridgeActorSchema = z.object({
  id: z.string().regex(/^(persona|bot)_/),
  name: z.string(),
  avatarEmoji: z.string().nullable(),
})
export type BridgeActor = z.infer<typeof bridgeActorSchema>

export const bridgeChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("message"), message: bridgeMessageSchema }),
  z.object({ kind: z.literal("message_removed"), messageId: z.string().min(1) }),
])
export type BridgeChange = z.infer<typeof bridgeChangeSchema>

export const bridgeEventsSchema = z.object({
  changes: z.array(bridgeChangeSchema),
  users: z.array(bridgeUserSchema),
  actors: z.array(bridgeActorSchema).default([]),
  cursor: bridgeSequenceSchema,
  hasMore: z.boolean(),
})
export type BridgeEvents = z.infer<typeof bridgeEventsSchema>
