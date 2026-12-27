import { z } from "zod"
import {
  BOT_INVOCATION_CAPABILITIES,
  BOT_INVOCATION_TRIGGERS,
  BOT_INVOCATION_CANCELLATION_REASONS,
  BOT_RUNTIME_KINDS,
  BOT_RUNTIME_STATUSES,
  BOT_TRAITS,
  CONVERSATION_STATUSES,
  WORKSPACE_PERMISSION_SCOPES,
  SHARED_SOURCE_STREAM_KINDS,
  STREAM_TYPES,
  VISIBILITY_OPTIONS,
  MEMORY_MODES,
  AUTHOR_TYPES,
  LABEL_ACTOR_TYPES,
  LABELABLE_RESOURCE_TYPES,
  PROCESSING_STATUSES,
  EXTRACTION_CONTENT_TYPES,
  THREA_CALLBACK_TOKEN_HEADER,
  THREA_APPROVAL_HEADER,
  AGENT_APPROVAL_STATUSES,
  DECISION_OPTION_TONES,
  DECISION_REQUEST_STATUSES,
  DELEGATION_STATUSES,
  E2E_KEY_WRAP_RECIPIENT_KINDS,
  EMOJI_TYPES,
  WORKSPACE_INTEGRATION_PROVIDERS,
  WORKSPACE_INTEGRATION_STATUSES,
  WORKSPACE_INVITABLE_ROLES,
  INVITATION_STATUSES,
  MODEL_ACCESS,
  MODEL_TIERS,
  signUploadPartsSchema,
} from "@threahq/types"
import type { StreamConversationMap, WorkspacePermissionSlug } from "@threahq/types"
import {
  memoDetailSchema,
  memoRecallSchema,
  memoSearchResultSchema,
  recallMemosSchema,
  searchMemosSchema,
} from "@threahq/memory"
import {
  publicSearchSchema,
  listMyBotsSchema,
  listStreamsSchema,
  listMessagesSchema,
  listConversationsSchema,
  getStreamConversationMapSchema,
  listConversationMessagesSchema,
  sendMessageSchema,
  updateMessageSchema,
  updateStreamSchema,
  createStreamSchema,
  addStreamMemberSchema,
  listMembersSchema,
  listUsersSchema,
  listEmojisSchema,
  listMyMostUsedEmojisSchema,
  searchAttachmentsSchema,
  startAttachmentUploadSchema,
  findMessagesByMetadataSchema,
  upsertPresenceSchema,
  createRuntimeSessionSchema,
  provisionSessionKeyWrapsSchema,
  renameRuntimeSessionSchema,
  rebindRuntimeSessionSchema,
  endRuntimeSessionSchema,
  listStartableRuntimeSessionsSchema,
  failRuntimeSessionStartSchema,
  briefRuntimeSessionSchema,
  claimInvocationSchema,
  adoptRuntimeRunSchema,
  renewInvocationClaimSchema,
  reportInvocationProgressSchema,
  completeInvocationSchema,
  failInvocationSchema,
  recordInvocationStepSchema,
  recordSealedInvocationStepSchema,
  startSealedInvocationStepSchema,
  sendInvocationMessageSchema,
  sendSealedInvocationMessageSchema,
  completeSealedInvocationSchema,
  createLabelSchema,
  updateLabelSchema,
  assignLabelByNameSchema,
  unassignLabelByNameSchema,
  listDelegationsQuerySchema,
  claimDelegationSchema,
  reportDelegationStatusSchema,
  completeDelegationSchema,
  failDelegationSchema,
  createDecisionSchema,
  requestDelegationAccessSchema,
  listDocsQuerySchema,
  createDocSchema,
  editDocSchema,
  commentOnDocSectionSchema,
  moveDocSchema,
  listAuditEventsSchema,
  createInvitationsSchema,
  createInvitationLinkSchema,
  updateInvitationLinkSchema,
  changeMemberRoleSchema,
  createBotSchema,
  updateBotSchema,
  createBotWebhookSchema,
  updateBotWebhookSchema,
} from "./schemas"
import { createApiKeySchema, updateApiKeySchema } from "./api-key-schemas"

const streamSchema = z.object({
  id: z.string(),
  type: z.enum(STREAM_TYPES),
  displayName: z.string(),
  slug: z.string().optional(),
  description: z.string().optional(),
  visibility: z.string(),
  memoryMode: z.enum(MEMORY_MODES).describe("GAM memory automation gate: 'auto' extracts memos, 'off' disables it"),
  parentStreamId: z.string().optional(),
  rootStreamId: z.string().optional(),
  anchorId: z
    .string()
    .optional()
    .describe(
      "Canonical id of the timeline item a thread anchors on. The prefix is the kind: 'msg_…' for a message, 'event_…' for a card. Present on threads only."
    ),
  e2eEnabled: z
    .boolean()
    .optional()
    .describe(
      "True when the stream is end-to-end encrypted. Its message bodies arrive as `sealed` ciphertext with an opaque `content` placeholder, and a plaintext send is rejected with E2E_STREAM_REQUIRES_CIPHERTEXT."
    ),
  createdAt: z.string().datetime(),
  archivedAt: z.string().datetime().optional().describe("When the stream's own archive flag was set."),
  archived: z
    .literal(true)
    .optional()
    .describe(
      "Present (true) when the stream is read-only because it, or an ancestor, is archived. A thread under an archived channel carries this without `archivedAt`. Writes are refused with STREAM_READ_ONLY."
    ),
})

const attachmentSummarySchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  processingStatus: z.enum(PROCESSING_STATUSES).optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
})

const sealedEnvelopeSchema = z.object({
  v: z.number(),
  keyGeneration: z.number().int().min(0),
  iv: z.string(),
  aad: z.string(),
})

const sealedMessageSchema = z.object({
  ciphertext: z.string(),
  envelope: sealedEnvelopeSchema,
})

const sealedWrapSchema = z.object({
  keyGeneration: z.number().int().min(0),
  wrapEnc: z.string(),
  wrapCt: z.string(),
})

const messageSchema = z.object({
  id: z.string(),
  streamId: z.string(),
  sequence: z.string().describe("Numeric sequence as string"),
  authorId: z.string(),
  authorType: z.enum(AUTHOR_TYPES),
  authorDisplayName: z.string().optional(),
  content: z.string(),
  replyCount: z.number().int(),
  threadStreamId: z.string().optional(),
  clientMessageId: z.string().optional(),
  sentVia: z
    .string()
    .optional()
    .describe('Present when the message was sent through the API with a user or bot key; "api_key:<id>" names the key'),
  metadata: z
    .record(z.string(), z.string())
    .describe("External references attached by the sender. Always present; empty when unset."),
  attachments: z.array(attachmentSummarySchema).optional(),
  revision: z.number().int().positive().describe("1 for the original body, +1 per edit"),
  editedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  sealed: sealedMessageSchema
    .optional()
    .describe(
      "Present only on messages in an end-to-end-encrypted stream. `content` is the placeholder the server stores in place of the body; this is the real one, which only a holder of a key the stream is wrapped to can open. Recover the stream key from GET /streams/{streamId}/e2e/key-wraps, then decrypt under the generation named in the envelope. Absent on the handful of messages sealed under the pre-stream-key scheme, which this wire does not describe."
    ),
})

const conversationSchema = z.object({
  id: z.string(),
  streamId: z.string().describe("Anchor stream the conversation lives in (may be a thread)"),
  rootStreamId: z.string().describe("Effective root of the anchor — the stream whose access governs the conversation"),
  topicSummary: z.string().nullable(),
  summary: z.string().nullable(),
  status: z.enum(CONVERSATION_STATUSES),
  messageCount: z.number().int().describe("Number of primary member messages"),
  participantIds: z.array(z.string()).describe("Distinct author ids of the member messages"),
  lastActivityAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  archived: z
    .literal(true)
    .optional()
    .describe(
      "Present (true) when the anchor stream is archived or sealed by an archived ancestor. The conversation is read-only; writes are refused with STREAM_READ_ONLY."
    ),
})

const streamConversationMapSchema = z.object({
  conversations: z
    .array(
      z.object({
        id: z.string(),
        streamId: z
          .string()
          .describe("Anchor stream the conversation lives in: the requested stream, or one of its threads"),
        topicSummary: z.string().nullable(),
        topicSummaryRevision: z
          .number()
          .int()
          .describe("Increases each time the title changes; of two copies of a conversation, the higher one is newer"),
        status: z.enum(CONVERSATION_STATUSES),
        createdAt: z.string().datetime(),
        lastActivityAt: z.string().datetime(),
        messageCount: z
          .number()
          .int()
          .describe(
            "Number of primary member messages posted in the conversation's `streamId`, deleted ones included; equals the sum of the conversation's `count` in `days`. Secondary (referenced) messages are not counted."
          ),
      })
    )
    .describe(
      "Every conversation of the stream and of its threads with at least one message there, oldest first, without a page limit"
    ),
  days: z
    .array(
      z.object({
        day: z.string().describe("Local date `YYYY-MM-DD` in the requested `tz`"),
        conversationId: z.string(),
        count: z
          .number()
          .int()
          .positive()
          .describe("Primary member messages of the conversation posted that day, deleted ones included"),
        firstMessageId: z
          .string()
          .describe(
            "The conversation's earliest message that day, preferring one that is not deleted; a target to jump to"
          ),
      })
    )
    .describe(
      "One entry per local day and conversation that has messages that day, ordered by day, then as in `conversations`"
    ),
}) satisfies z.ZodType<StreamConversationMap>

const contentRangeSchema = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
})

const sharedMessageSlotSchema = z.discriminatedUnion("state", [
  z.object({
    type: z.literal("sharedMessage"),
    state: z.literal("ok"),
    messageId: z.string(),
    streamId: z.string(),
    authorId: z.string(),
    authorType: z.enum(AUTHOR_TYPES),
    authorDisplayName: z.string().optional(),
    content: z
      .string()
      .describe(
        "The pinned source content as markdown — the revision and span the pointer names, not the source as it reads now. The canonical rich-text JSON stays internal."
      ),
    version: z.number().int().positive().describe("The source revision this slot renders."),
    currentRevision: z
      .number()
      .int()
      .positive()
      .describe(
        "The source's current revision; greater than `version` once the source was edited after the reference was made."
      ),
    range: contentRangeSchema
      .nullable()
      .describe("The referenced span of the revision, or null for the whole message."),
    editedAt: z.string().datetime().nullable(),
    createdAt: z.string().datetime(),
    attachments: z.array(attachmentSummarySchema).describe("Source attachments; empty when the slot renders a span."),
  }),
  z.object({
    type: z.literal("sharedMessage"),
    state: z.literal("deleted"),
    messageId: z.string(),
    deletedAt: z.string().datetime(),
  }),
  z.object({ type: z.literal("sharedMessage"), state: z.literal("missing"), messageId: z.string() }),
  z.object({
    type: z.literal("sharedMessage"),
    state: z.literal("private"),
    messageId: z.string(),
    sourceStreamKind: z.enum(SHARED_SOURCE_STREAM_KINDS),
    sourceVisibility: z.enum(VISIBILITY_OPTIONS),
  }),
  z.object({
    type: z.literal("sharedMessage"),
    state: z.literal("truncated"),
    messageId: z.string(),
    streamId: z.string(),
  }),
])

const slotMapSchema = z
  .record(z.string(), sharedMessageSlotSchema)
  .describe(
    "Hydration for shared-message pointers in the returned messages, keyed by the pointer's reference: `shared:<messageId>` (legacy, current revision), `shared:<messageId>@<version>` (pinned revision) or `shared:<messageId>@<version>:<from>-<to>` (pinned span). Always present; empty when no message references a shared source."
  )

const sendMessageResponseSchema = z.object({
  data: messageSchema,
  conversationId: z
    .string()
    .optional()
    .describe("The conversation the message was assigned to; present when the request declared a `conversation`."),
  slots: slotMapSchema,
})

const searchResultSchema = z.object({
  id: z.string(),
  streamId: z.string(),
  sequence: z.string().describe("Numeric sequence as string"),
  content: z.string(),
  authorId: z.string(),
  authorType: z.enum(AUTHOR_TYPES),
  authorDisplayName: z.string().optional(),
  replyCount: z.number().int(),
  metadata: z
    .record(z.string(), z.string())
    .describe("External references attached by the sender. Always present; empty when unset."),
  editedAt: z.string().datetime().optional(),
  createdAt: z.string().datetime(),
  rank: z.number(),
})

const memberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  slug: z.string(),
  avatarUrl: z.string().optional(),
  joinedAt: z.string().datetime(),
})

const userSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  email: z.string().optional(),
  avatarUrl: z.string().optional(),
  role: z.string(),
})

const emojiSchema = z.object({
  shortcode: z.string().describe("What to write in a message or pass as a reaction, colon-wrapped: `:+1:`."),
  type: z.enum(EMOJI_TYPES),
  emoji: z.string().optional().describe("The Unicode character. Native emoji only."),
  aliases: z.array(z.string()).describe("Other shortcodes for the same emoji, colon-wrapped. Often empty."),
  imageUrl: z.string().optional().describe("Path of the image, relative to the API host. Custom emoji only."),
})

const labelSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  creatorActorType: z.enum(LABEL_ACTOR_TYPES),
  creatorActorId: z.string(),
  name: z.string(),
  slug: z.string(),
  color: z.string(),
  emoji: z.string().nullable(),
  description: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  archivedAt: z.string().datetime().nullable(),
})

const labelAssignmentResponseSchema = z.object({
  labelId: z.string(),
  resourceType: z.enum(LABELABLE_RESOURCE_TYPES),
  resourceId: z.string(),
  actorType: z.enum(LABEL_ACTOR_TYPES),
  actorId: z.string(),
  workspaceId: z.string(),
  assignedAt: z.string().datetime(),
})

const labelCatalogSchema = z.object({
  labels: z.array(labelSchema),
  assignments: z.array(labelAssignmentResponseSchema),
})

const labelAssignmentResultSchema = z.object({
  label: labelSchema,
  assignment: labelAssignmentResponseSchema,
})

const botCommonFields = {
  id: z.string(),
  workspaceId: z.string(),
  traits: z.array(z.enum(BOT_TRAITS)),
  slug: z.string().nullable(),
  name: z.string(),
  description: z.string().nullable(),
  avatarEmoji: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  archivedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}

const personalBotSchema = z.object({
  ...botCommonFields,
  type: z.literal("personal"),
  ownerUserId: z.string(),
  readsAsOwner: z.boolean(),
})

const modelCatalogEntrySchema = z.object({
  id: z.string().describe("Model id, as personas and `subagentModels` name it"),
  label: z.string(),
  lab: z.string().describe("The lab that makes the model, e.g. `anthropic`"),
  tier: z.enum(MODEL_TIERS),
  recommendedRank: z.number().int().nullable().describe("1-based position among recommended models, or null"),
  supersededBy: z.string().nullable().describe("Id of the newer model that replaces this one, or null"),
  singleRegion: z.boolean().describe("The model runs in one region only"),
  price: z
    .object({ inputPerMTok: z.number(), outputPerMTok: z.number() })
    .nullable()
    .describe("USD per million tokens, or null when the price is unknown"),
  access: z
    .enum(MODEL_ACCESS)
    .describe(
      "`available`, `premium_disabled` (a workspace admin has not turned on premium models) or `plan_locked` " +
        "(the workspace's plan does not include the model)"
    ),
})

const apiVersionInfoSchema = z.object({
  pinned: z
    .string()
    .nullable()
    .describe("The key's pinned version, or null when the key is unpinned and tracks the current version"),
  resolved: z.string().describe("Version this request resolved to (header override, else pin, else current)"),
  current: z.string().describe("The latest API version"),
  supported: z.array(z.string()).describe("All versions the API currently accepts"),
})

const principalSchema = z.union([
  z.object({
    kind: z.literal("user"),
    workspaceId: z.string(),
    userId: z.string(),
    apiVersion: apiVersionInfoSchema,
  }),
  z.object({
    kind: z.literal("bot"),
    workspaceId: z.string(),
    botId: z.string(),
    botType: z.literal("shared"),
    traits: z.array(z.enum(BOT_TRAITS)),
    ownerUserId: z.null(),
    apiVersion: apiVersionInfoSchema,
  }),
  z.object({
    kind: z.literal("bot"),
    workspaceId: z.string(),
    botId: z.string(),
    botType: z.literal("personal"),
    traits: z.array(z.enum(BOT_TRAITS)),
    ownerUserId: z.string(),
    apiVersion: apiVersionInfoSchema,
  }),
])

const attachmentExtractionSchema = z.object({
  contentType: z.enum(EXTRACTION_CONTENT_TYPES),
  summary: z.string(),
  fullText: z.string().nullable(),
  structuredData: z.unknown().nullable(),
  pdfMetadata: z.unknown().nullable().optional(),
  textMetadata: z.unknown().nullable().optional(),
  wordMetadata: z.unknown().nullable().optional(),
  excelMetadata: z.unknown().nullable().optional(),
})

const attachmentSearchResultSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  contentType: z.enum(EXTRACTION_CONTENT_TYPES).nullable(),
  summary: z.string().nullable(),
  streamId: z.string().optional(),
  messageId: z.string().optional(),
  createdAt: z.string().datetime(),
})

const attachmentUploadSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  processingStatus: z.enum(PROCESSING_STATUSES),
  createdAt: z.string().datetime(),
})

const attachmentUploadStartSchema = z.object({
  attachment: attachmentUploadSchema,
  partSizeBytes: z.number().int(),
  partCount: z.number().int(),
})

const attachmentUploadPartsSchema = z.object({
  parts: z.array(z.object({ partNumber: z.number().int(), url: z.string(), sizeBytes: z.number().int() })),
  uploaded: z.array(z.object({ partNumber: z.number().int(), sizeBytes: z.number().int() })),
  expiresIn: z.number().int(),
})

const attachmentDetailsSchema = z.object({
  id: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int(),
  processingStatus: z.enum(PROCESSING_STATUSES),
  createdAt: z.string().datetime(),
  extraction: attachmentExtractionSchema.nullable(),
})

const attachmentUrlSchema = z.object({
  url: z.string().url(),
  expiresIn: z.number().int(),
})

const botRuntimePresenceSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  botId: z.string(),
  runtimeKind: z.enum(BOT_RUNTIME_KINDS),
  instanceId: z.string(),
  displayName: z.string().nullable(),
  status: z.enum(BOT_RUNTIME_STATUSES),
  acceptingInvocations: z.boolean(),
  capabilities: z.record(z.string(), z.unknown()),
  statusText: z.string().nullable(),
  lastSeenAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

const externalHistoryMessageSchema = z.object({
  messageId: z.string(),
  role: z.enum(["user", "assistant"]),
  authorId: z.string(),
  authorType: z.enum(AUTHOR_TYPES),
  authorDisplayName: z.string().optional(),
  contentMarkdown: z.string(),
  createdAt: z.string().datetime(),
})

const externalContextHandleSchema = z.object({
  kind: z.literal("inline"),
  messages: z.array(externalHistoryMessageSchema),
})

const sealedTurnContextSchema = z.object({
  callbackToken: z.string(),
  wraps: z.array(sealedWrapSchema),
  history: z.array(
    sealedMessageSchema.extend({
      role: z.enum(["user", "assistant"]),
      sequence: z.string(),
    })
  ),
  prompt: sealedMessageSchema,
  reply: z.object({ keyGeneration: z.number().int().min(0), senderId: z.string() }),
  trigger: z
    .object({
      messageId: z.string(),
      authorName: z.string(),
      authorType: z.enum(AUTHOR_TYPES),
      createdAt: z.string().datetime(),
    })
    .optional(),
})

const claimedInvocationSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  rootStreamId: z.string(),
  activeStreamId: z.string(),
  sourceMessageId: z.string(),
  responseStreamId: z.string(),
  actor: z.object({ type: z.literal("bot"), id: z.string(), slug: z.string() }),
  trigger: z.enum(BOT_INVOCATION_TRIGGERS).exclude(["runtime-origin"]),
  requiredCapability: z.enum(BOT_INVOCATION_CAPABILITIES),
  promptMarkdown: z.string(),
  sourceRevision: z.number().int().min(0),
  authorUserId: z.string(),
  mentionedActorSlugs: z.array(z.string()),
  claimToken: z.string(),
  claimExpiresAt: z.string().datetime(),
  runtimeSessionId: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  context: externalContextHandleSchema.optional(),
  sealedContext: sealedTurnContextSchema.optional(),
})

const runtimeSessionLinkSchema = z.object({
  linkId: z.string(),
  rootStreamId: z.string(),
  activeStreamId: z.string(),
  runtimeSessionId: z.string(),
  streamUrlPath: z.string(),
  e2eEnabled: z.boolean().optional(),
})
const ownerE2eKeySchema = z.object({ keyId: z.string(), publicKey: z.string() })
const provisionedWrapsSchema = z.object({ stored: z.number().int() })

const myE2eKeySchema = z.object({
  keyId: z.string(),
  publicKey: z.string().describe("Base64 X25519 public key"),
  encryptedPrivateBundle: z.string().describe("Base64 `[version | iv | AES-GCM ciphertext]` of the private key"),
  kdfSalt: z.string().describe("Base64 Argon2id salt"),
  kdfParams: z.object({
    algorithm: z.literal("argon2id"),
    m: z.number().int().describe("Memory cost in kibibytes"),
    t: z.number().int().describe("Iterations"),
    p: z.number().int().describe("Parallelism"),
    version: z.number().int().describe("Argon2 version (19 = 0x13)"),
  }),
  createdAt: z.string(),
})

const streamE2eKeyWrapSchema = z.object({
  keyGeneration: z.number().int().min(0),
  recipientKeyId: z.string(),
  recipientKind: z.enum(E2E_KEY_WRAP_RECIPIENT_KINDS),
  wrapEnc: z.string().describe("Base64 HPKE encapsulation"),
  wrapCt: z.string().describe("Base64 HPKE-wrapped stream key"),
})

const streamE2eKeyWrapsSchema = z.object({
  currentKeyGeneration: z.number().int().min(0).describe("Generation new messages are sealed under"),
  ownerUserId: z.string(),
  wraps: z.array(streamE2eKeyWrapSchema),
})

const renamedRuntimeSessionLinkSchema = runtimeSessionLinkSchema.extend({ displayName: z.string() })

const endedRuntimeSessionLinkSchema = z.object({
  linkId: z.string(),
  rootStreamId: z.string(),
  activeStreamId: z.string(),
  status: z.literal("ended"),
})

const startableRuntimeSessionSchema = z.object({
  rootStreamId: z.string(),
  instanceId: z.string(),
  runtimeSessionId: z.string(),
  runtimeKind: z.enum(BOT_RUNTIME_KINDS),
  displayName: z.string().nullable(),
  model: z.string().nullable(),
})

const briefedRuntimeSessionSchema = z.object({
  invocationId: z.string(),
  streamId: z.string(),
})

const delegationSchema = z.object({
  id: z.string(),
  streamId: z.string(),
  title: z.string(),
  status: z.enum(DELEGATION_STATUSES),
  claimedByLabel: z.string().optional(),
  statusNote: z.string().optional(),
  resultMessageId: z.string().optional(),
  sourceConversationId: z.string().optional(),
  createdAt: z.string().datetime(),
  statusChangedAt: z.string().datetime(),
})

const inspectedDelegationSchema = delegationSchema.extend({
  brief: z.string(),
  contextRefs: z.array(z.string()),
  claimExpiresAt: z.string().datetime().optional(),
})

const claimedDelegationSchema = delegationSchema.extend({
  brief: z.string(),
  contextRefs: z.array(z.string()),
  claimToken: z.string(),
  claimExpiresAt: z.string().datetime(),
})

const delegationHeartbeatSchema = z.object({ claimExpiresAt: z.string().datetime() })

const completedDelegationSchema = delegationSchema.extend({
  resultMessageId: z.string().optional(),
  resultThreadId: z.string().optional(),
})

const approvalSchema = z.object({
  id: z.string(),
  operationId: z.string(),
  status: z.enum(AGENT_APPROVAL_STATUSES),
  expiresAt: z
    .string()
    .datetime()
    .nullable()
    .describe("While pending, when the request lapses unanswered; once approved, when the token stops working"),
  note: z
    .string()
    .nullable()
    .describe("What the human wrote when answering, on approve or deny. Read it and follow it before acting"),
  token: z
    .string()
    .optional()
    .describe(
      `Present exactly once: on the first read after approval. Send it as the \`${THREA_APPROVAL_HEADER}\` header when retrying the call`
    ),
})

const decisionOptionResponseSchema = z.object({
  id: z.string(),
  label: z.string(),
  tone: z.enum(DECISION_OPTION_TONES),
})

const decisionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  streamId: z.string(),
  requesterBotId: z.string().optional(),
  requesterRuntimeSessionId: z.string().optional(),
  requesterInvocationId: z.string().optional(),
  title: z.string(),
  bodyMarkdown: z.string().optional(),
  options: z.array(decisionOptionResponseSchema),
  allowNote: z.boolean(),
  externalRef: z.string().optional(),
  status: z.enum(DECISION_REQUEST_STATUSES),
  resolution: z
    .object({
      optionId: z.string(),
      note: z.string().optional(),
      decidedBy: z.string(),
      decidedAt: z.string().datetime(),
    })
    .optional(),
  expiresAt: z.string().datetime().optional(),
  version: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

const delegationAccessRequestSchema = z.object({
  requestId: z.string().optional(),
  status: z.string(),
})

const invocationStatusSchema = z.object({ invocationId: z.string(), status: z.string() })
const invocationStepSchema = z.object({ invocationId: z.string(), sessionId: z.string(), stepId: z.string() })
const invocationUpdateSchema = z.discriminatedUnion("delivery", [
  z.object({
    delivery: z.literal("plaintext"),
    sourceRevision: z.number().int().min(0),
    promptMarkdown: z.string(),
    mentionedActorSlugs: z.array(z.string()),
  }),
  z.object({
    delivery: z.literal("sealed"),
    sourceRevision: z.number().int().min(0),
    prompt: sealedMessageSchema,
    wraps: z.array(sealedWrapSchema),
    reply: z.object({ keyGeneration: z.number().int().min(0), senderId: z.string() }),
  }),
])
const renewedInvocationSchema = z.discriminatedUnion("status", [
  z.object({
    invocationId: z.string(),
    status: z.literal("active"),
    claimExpiresAt: z.string().datetime(),
    sourceRevision: z.number().int().min(0),
    update: invocationUpdateSchema.optional(),
  }),
  z.object({
    invocationId: z.string(),
    status: z.literal("cancelled"),
    claimExpiresAt: z.null(),
    sourceRevision: z.number().int().min(0),
    reason: z.enum(BOT_INVOCATION_CANCELLATION_REASONS),
  }),
])
const completedInvocationSchema = z.object({ invocationId: z.string(), message: messageSchema.nullable() })
const sealedCompletedInvocationSchema = z.object({
  invocationId: z.string(),
  sessionId: z.string(),
  messageId: z.string().nullable(),
})
const sealedMessageResultSchema = z.object({ messageId: z.string() })
const invocationMessageSchema = z.object({ invocationId: z.string(), sessionId: z.string(), messageId: z.string() })

const errorSchema = z.object({
  error: z.string(),
  code: z.string().optional().describe("Machine-readable error code, e.g. INVALID_API_VERSION"),
  details: z.record(z.string(), z.unknown()).optional(),
})

function paginated(itemSchema: z.ZodType) {
  return z.object({
    data: z.array(itemSchema),
    hasMore: z.boolean(),
    cursor: z.string().nullable(),
  })
}

const auditEventSchema = z.object({
  id: z.string(),
  occurredAt: z.string().describe("ISO 8601"),
  actor: z.object({ type: z.string(), id: z.string() }),
  onBehalfOfUserId: z.string().nullable().describe("The user a key or agent acted for"),
  authRef: z.string().nullable().describe("The API key id; null for browser sessions"),
  operation: z.string(),
  accessKind: z.string(),
  outcome: z.string(),
  subjects: z
    .array(z.object({ type: z.string(), id: z.string().optional() }).catchall(z.unknown()))
    .nullable()
    .describe("What the operation touched; refs may carry sequence or count ranges"),
  detail: z.record(z.string(), z.unknown()).nullable(),
  ip: z.string().nullable().describe("Only on rows where the caller is the actor"),
  userAgent: z.string().nullable().describe("Only on rows where the caller is the actor"),
})

const docSchema = z.object({
  id: z.string(),
  hostStreamId: z.string().nullable(),
  title: z.string().nullable(),
  seq: z.number().int(),
  createdAt: z.string().datetime(),
})

const docBodySchema = docSchema.extend({ markdown: z.string() })

const docEditSchema = z.object({
  id: z.string(),
  title: z.string().nullable(),
  seq: z.number().int(),
  touchedBlockIds: z.array(z.string()),
  markdown: z.string(),
})

const docCommentSchema = z.object({
  threadId: z.string().describe("The block's comment thread: created on the first comment, reused after."),
  message: messageSchema,
})

function dataEnvelope(itemSchema: z.ZodType) {
  return z.object({ data: itemSchema })
}

function dataArrayEnvelope(itemSchema: z.ZodType) {
  return z.object({ data: z.array(itemSchema) })
}

const workspaceIdParam = {
  name: "workspaceId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Workspace ID (prefixed ULID)",
}

const blockIdParam = {
  name: "blockId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Block ID (blk_…), as marked in the doc's markdown",
}

const docIdParam = {
  name: "docId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Doc ID (a stream_ ULID of type doc)",
}

const streamIdParam = {
  name: "streamId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Stream ID (prefixed ULID)",
}

const messageIdParam = {
  name: "messageId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Message ID (prefixed ULID)",
}

const emojiParam = {
  name: "emoji",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Unicode emoji or shortcode (e.g. `:+1:`), URL-encoded",
}

const conversationIdParam = {
  name: "conversationId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Conversation ID (prefixed ULID)",
}

const memoIdParam = {
  name: "memoId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Memo ID (prefixed ULID)",
}

const attachmentIdParam = {
  name: "attachmentId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Attachment ID (prefixed ULID)",
}

const labelIdParam = {
  name: "labelId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Label ID (prefixed ULID)",
}

const integrationProviderParam = {
  name: "provider",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Integration provider: `github` or `linear`",
}

const integrationIdParam = {
  name: "integrationId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Integration ID (an installation `id` from listIntegrations)",
}

const integrationBaseSchema = {
  id: z.string(),
  workspaceId: z.string(),
  status: z.enum(WORKSPACE_INTEGRATION_STATUSES),
  installedBy: z.string().describe("Workspace user who connected the integration"),
  createdAt: z.string(),
  updatedAt: z.string(),
}

const githubIntegrationSchema = z.object({
  ...integrationBaseSchema,
  provider: z.literal("github"),
  accountLogin: z.string().nullable(),
  installationId: z.string().nullable(),
  accountType: z.enum(["Organization", "User"]).nullable(),
  repositorySelection: z.enum(["all", "selected"]).nullable(),
  configurationUrl: z.string().nullable().describe("Where a human manages the installation on GitHub"),
  permissions: z.record(z.string(), z.string()),
  repositories: z.array(z.object({ fullName: z.string(), private: z.boolean() })),
  rateLimit: z.object({ remaining: z.number().nullable(), resetAt: z.string().nullable() }),
})

const linearIntegrationSchema = z.object({
  ...integrationBaseSchema,
  provider: z.literal("linear"),
  organizationId: z.string().nullable(),
  organizationName: z.string().nullable(),
  organizationUrlKey: z.string().nullable(),
  authorizedUser: z.object({ id: z.string(), name: z.string(), email: z.string().nullable() }).nullable(),
  scope: z.string().nullable(),
  rateLimit: z.object({
    requestsRemaining: z.number().nullable(),
    requestsResetAt: z.string().nullable(),
    complexityRemaining: z.number().nullable(),
    complexityResetAt: z.string().nullable(),
  }),
})

const githubIntegrationStatusSchema = z.object({
  provider: z.literal("github"),
  configured: z.boolean().describe("Whether this Threa deployment has the GitHub app set up"),
  integrations: z.array(githubIntegrationSchema).describe("Every installation, one per GitHub account"),
})

const linearIntegrationStatusSchema = z.object({
  provider: z.literal("linear"),
  configured: z.boolean().describe("Whether this Threa deployment has the Linear OAuth app set up"),
  integration: linearIntegrationSchema.nullable(),
})

const integrationStatusSchema = z.discriminatedUnion("provider", [
  githubIntegrationStatusSchema,
  linearIntegrationStatusSchema,
])

const integrationSchema = z.discriminatedUnion("provider", [githubIntegrationSchema, linearIntegrationSchema])

const integrationListSchema = z.object({
  providers: z
    .array(z.object({ provider: z.enum(WORKSPACE_INTEGRATION_PROVIDERS), configured: z.boolean() }))
    .describe("Whether this Threa deployment has an app set up for each provider; unconfigured ones cannot connect"),
  installations: z
    .array(integrationSchema)
    .describe("Every installation in the workspace, any status. Act on one by its `id`."),
})

const invitationIdParam = {
  name: "invitationId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Invitation ID (prefixed ULID)",
}

const userIdParam = {
  name: "userId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Workspace user ID (prefixed ULID), as listUsers returns it",
}

const invitationSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  kind: z.enum(["email", "link"]).describe("`email` invites one address; `link` is a shareable multi-use link"),
  email: z.string().nullable().describe("The invited address; null for a link"),
  role: z.enum(WORKSPACE_INVITABLE_ROLES),
  invitedBy: z.string().describe("Workspace user who created the invitation"),
  status: z.enum(INVITATION_STATUSES),
  note: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  maxUses: z.number().nullable().describe("Link only: how many people may join through it; null is unlimited"),
  useCount: z.number(),
})

const keyIdParam = {
  name: "keyId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "API key ID (prefixed ULID)",
}

const botIdParam = {
  name: "botId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Bot ID (prefixed ULID)",
}

const hookIdParam = {
  name: "hookId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Incoming webhook ID (prefixed ULID)",
}

const apiKeyFields = {
  id: z.string(),
  name: z.string(),
  keyPrefix: z.string().describe("The key's first characters, to recognize it by; the full key is never shown again"),
  scopes: z.array(z.string()),
  apiVersion: z.string().nullable().describe("Pinned API version; null tracks the current version"),
  lastUsedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
}

const userApiKeySchema = z.object({
  ...apiKeyFields,
  createdByKeyId: z
    .string()
    .nullable()
    .describe(
      "The API key that created this key, or null when it was created in Threa. Revoking that key revokes this one."
    ),
})

const botApiKeySchema = z.object({ ...apiKeyFields, botId: z.string() })

const sharedBotSchema = z.object({
  ...botCommonFields,
  type: z.literal("shared"),
  ownerUserId: z.null(),
  readsAsOwner: z.literal(false),
})

const botSchema = z.union([personalBotSchema, sharedBotSchema])

const botStreamGrantSchema = z.object({
  streamId: z.string(),
  grantedBy: z.string().describe("Who granted the access: a workspace user ID"),
  grantedAt: z.string(),
})

const incomingWebhookSchema = z.object({
  id: z.string(),
  botId: z.string(),
  streamId: z.string().describe("The stream the webhook posts into, as the bot"),
  name: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
})

const BOT_MANAGEMENT_RULE =
  "A shared bot needs bots:manage; a personal bot can only be managed by its owner, with bots:create:personal. " +
  "404 NOT_FOUND when the bot does not exist; 403 FORBIDDEN when the caller cannot manage it."

const callbackTokenHeaderParam = {
  name: THREA_CALLBACK_TOKEN_HEADER,
  in: "header" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Per-claim callback token from the sealed claim response (binds the caller to the assigned session).",
}

const decisionIdParam = {
  name: "id",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Decision request ID (prefixed ULID)",
}

const approvalIdParam = {
  name: "approvalId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "The approvalId from an APPROVAL_REQUIRED error",
}

const approvalHeaderParam = {
  name: THREA_APPROVAL_HEADER,
  in: "header" as const,
  required: false,
  schema: { type: "string" as const },
  description: "Approval token from getApproval, for retrying a call a human approved.",
}

const delegationIdParam = {
  name: "delegationId",
  in: "path" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Delegation ID (prefixed ULID)",
}

const delegationTokenHeaderParam = {
  name: THREA_CALLBACK_TOKEN_HEADER,
  in: "header" as const,
  required: true,
  schema: { type: "string" as const },
  description: "Per-claim token from the delegation claim response (binds the caller to its claim).",
}

export type OperationId =
  | "searchMessages"
  | "searchMemos"
  | "recallMemos"
  | "getMemo"
  | "uploadAttachment"
  | "startAttachmentUpload"
  | "signAttachmentUploadParts"
  | "completeAttachmentUpload"
  | "searchAttachments"
  | "getAttachment"
  | "getAttachmentDownloadUrl"
  | "downloadAttachment"
  | "upsertBotRuntimePresence"
  | "createBotRuntimeSession"
  | "getBotOwnerE2eKey"
  | "provisionStreamE2eKeyWraps"
  | "renameBotRuntimeSession"
  | "rebindBotRuntimeSession"
  | "endBotRuntimeSession"
  | "listStartableBotRuntimeSessions"
  | "failBotRuntimeSessionStart"
  | "briefBotRuntimeSession"
  | "adoptBotRuntimeRun"
  | "claimBotInvocation"
  | "renewBotInvocationClaim"
  | "reportBotInvocationProgress"
  | "recordBotInvocationStep"
  | "startBotInvocationSealedStep"
  | "recordBotInvocationSealedStep"
  | "sendBotInvocationMessage"
  | "sendBotInvocationSealedMessage"
  | "completeBotInvocationSealed"
  | "completeBotInvocation"
  | "failBotInvocation"
  | "listDelegations"
  | "getDelegation"
  | "claimDelegation"
  | "releaseDelegation"
  | "heartbeatDelegation"
  | "reportDelegationStatus"
  | "completeDelegation"
  | "failDelegation"
  | "requestDelegationAccess"
  | "createDecision"
  | "cancelDecision"
  | "getDecision"
  | "getApproval"
  | "listStreams"
  | "getStream"
  | "updateStream"
  | "archiveStream"
  | "unarchiveStream"
  | "createStream"
  | "joinStream"
  | "addStreamMember"
  | "removeStreamMember"
  | "listStreamE2eKeyWraps"
  | "listMembers"
  | "listMessages"
  | "sendMessage"
  | "listConversations"
  | "getStreamConversationMap"
  | "getConversation"
  | "listConversationMessages"
  | "findMessagesByMetadata"
  | "updateMessage"
  | "deleteMessage"
  | "addMessageReaction"
  | "removeMessageReaction"
  | "listUsers"
  | "listEmojis"
  | "listMyMostUsedEmojis"
  | "listAuditEvents"
  | "listLabels"
  | "createLabel"
  | "assignLabel"
  | "unassignLabel"
  | "updateLabel"
  | "deleteLabel"
  | "listInvitations"
  | "createInvitations"
  | "createInvitationLink"
  | "updateInvitationLink"
  | "revokeInvitation"
  | "resendInvitation"
  | "changeMemberRole"
  | "removeMember"
  | "listIntegrations"
  | "getIntegration"
  | "createIntegrationInstallUrl"
  | "syncIntegration"
  | "deleteIntegration"
  | "listUserApiKeys"
  | "createUserApiKey"
  | "updateUserApiKey"
  | "revokeUserApiKey"
  | "createBot"
  | "updateBot"
  | "archiveBot"
  | "restoreBot"
  | "listBotKeys"
  | "createBotKey"
  | "updateBotKey"
  | "revokeBotKey"
  | "listBotStreamGrants"
  | "grantBotStreamAccess"
  | "revokeBotStreamAccess"
  | "listBotWebhooks"
  | "createBotWebhook"
  | "updateBotWebhook"
  | "revokeBotWebhook"
  | "listDocs"
  | "getDoc"
  | "createDoc"
  | "editDoc"
  | "commentOnDocSection"
  | "moveDoc"
  | "getMe"
  | "listMyBots"
  | "getMyE2eKey"
  | "listModels"

export interface PublicApiRoute {
  method: "get" | "post" | "put" | "patch" | "delete"
  path: string
  operationId: OperationId
  summary: string
  description?: string
  tags: string[]
  scopes: WorkspacePermissionSlug[]
  parameters?: Array<{
    name: string
    in: "path" | "query" | "header"
    required: boolean
    schema: { type: string }
    description: string
  }>
  requestSchema?: z.ZodType
  requestIn?: "query" | "body" | "multipart"
  responseSchema: z.ZodType
  responseContentType?: string
  successStatus?: number
  canReturn404?: boolean
  canReturn409?: boolean
}

export function acceptsIdempotencyKey(route: Pick<PublicApiRoute, "method" | "requestIn">): boolean {
  return route.method !== "get" && route.requestIn !== "multipart"
}

export const PUBLIC_API_ROUTES: PublicApiRoute[] = [
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/messages/search",
    operationId: "searchMessages",
    summary: "Search messages",
    description: "Full-text and optional semantic search across accessible streams.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_SEARCH],
    parameters: [workspaceIdParam],
    requestSchema: publicSearchSchema,
    requestIn: "body",
    responseSchema: dataArrayEnvelope(searchResultSchema).extend({ slots: slotMapSchema }),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/memos/search",
    operationId: "searchMemos",
    summary: "Search memos",
    description:
      "Search preserved workspace memos with semantic, exact, or recent-first retrieval. `before` and `after` filter by when the source messages were posted, not when the memo was captured. Recent-first results are ordered by that time too, so neither `after` nor recent-first order lists newly captured memos first.",
    tags: ["Memos"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMOS_READ],
    parameters: [workspaceIdParam],
    requestSchema: searchMemosSchema,
    requestIn: "body",
    responseSchema: dataArrayEnvelope(memoSearchResultSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/memos/recall",
    operationId: "recallMemos",
    summary: "Recall memos for a message",
    description:
      "Find the memos a reply to this message should take into account, the same preparation Threa's own agent gets before it answers. Candidates are judged for relevance and only the ones that bear on the message come back, best first, at most five. An empty `data` with outcome `nothing_relevant` or `no_candidates` means memory holds nothing for it. `unscored`, `timeout` and `failed` mean recall could not judge, so fall back to memo search. Long messages are truncated.",
    tags: ["Memos"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMOS_READ],
    parameters: [workspaceIdParam],
    requestSchema: recallMemosSchema,
    requestIn: "body",
    responseSchema: memoRecallSchema,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/memos/{memoId}",
    operationId: "getMemo",
    summary: "Get a memo",
    description: "Retrieve a memo together with source stream and source message provenance.",
    tags: ["Memos"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMOS_READ],
    parameters: [workspaceIdParam, memoIdParam],
    responseSchema: dataEnvelope(memoDetailSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/attachments",
    operationId: "uploadAttachment",
    summary: "Upload an attachment",
    description:
      "Upload a file as multipart/form-data using field `file`. Include the returned attachment id in message markdown as `attachment:<id>` to attach it to a message.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE],
    parameters: [workspaceIdParam],
    requestIn: "multipart",
    responseSchema: dataEnvelope(attachmentUploadSchema),
    successStatus: 201,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/attachments/uploads",
    operationId: "startAttachmentUpload",
    summary: "Start a large attachment upload",
    description:
      "Reserve an attachment for a file larger than 104,857,600 bytes (100 MiB), to be uploaded in parts. Files of that size or smaller use the single-request upload and are refused here with 400 `USE_SINGLE_REQUEST_UPLOAD`. Files over the caller's limit are refused with 400 `ATTACHMENT_TOO_LARGE` and `details.maxSizeBytes`. Upload each part with `signAttachmentUploadParts`, then call `completeAttachmentUpload`. The returned id can be linked in a message as `attachment:<id>` once the upload completes.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: startAttachmentUploadSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(attachmentUploadStartSchema),
    successStatus: 201,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/attachments/{attachmentId}/parts",
    operationId: "signAttachmentUploadParts",
    summary: "Sign attachment upload parts",
    description:
      "Return presigned URLs for the given part numbers of a started upload. PUT each part's bytes to its URL with no Authorization header. `uploaded` lists the parts storage already holds, so a resumed upload can skip them; pass an empty list to only read it. Part numbers outside the upload are refused with 400 `INVALID_PART_NUMBERS` and `details.invalidPartNumbers`.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE],
    parameters: [workspaceIdParam, attachmentIdParam],
    requestSchema: signUploadPartsSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(attachmentUploadPartsSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/attachments/{attachmentId}/complete",
    operationId: "completeAttachmentUpload",
    summary: "Complete an attachment upload",
    description:
      "Assemble the uploaded parts and scan the file. Repeating a completed call returns the same attachment. Missing parts are refused with 409 `PARTS_MISSING` and `details.missingPartNumbers`; upload those and complete again.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE],
    parameters: [workspaceIdParam, attachmentIdParam],
    responseSchema: dataEnvelope(attachmentUploadSchema),
    successStatus: 201,
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/attachments/search",
    operationId: "searchAttachments",
    summary: "Search attachments",
    description:
      "Search accessible attachments by filename or extracted content. Omit query to browse the most recent attachments.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ],
    parameters: [workspaceIdParam],
    requestSchema: searchAttachmentsSchema,
    requestIn: "body",
    responseSchema: dataArrayEnvelope(attachmentSearchResultSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/attachments/{attachmentId}",
    operationId: "getAttachment",
    summary: "Get an attachment",
    description: "Retrieve attachment metadata and extracted content for an accessible attachment.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ],
    parameters: [workspaceIdParam, attachmentIdParam],
    responseSchema: dataEnvelope(attachmentDetailsSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/attachments/{attachmentId}/url",
    operationId: "getAttachmentDownloadUrl",
    summary: "Get an attachment download URL",
    description: "Create a short-lived signed URL for an accessible attachment.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ],
    parameters: [workspaceIdParam, attachmentIdParam],
    responseSchema: dataEnvelope(attachmentUrlSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/attachments/{attachmentId}/content",
    operationId: "downloadAttachment",
    summary: "Download an attachment",
    description: "Stream the bytes of an accessible attachment, with its stored content type and filename.",
    tags: ["Attachments"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_READ],
    parameters: [workspaceIdParam, attachmentIdParam],
    responseSchema: z.string(),
    responseContentType: "*/*",
    canReturn404: true,
  },

  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/presence",
    operationId: "upsertBotRuntimePresence",
    summary: "Heartbeat bot runtime presence",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: upsertPresenceSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(botRuntimePresenceSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions",
    operationId: "createBotRuntimeSession",
    summary: "Create or link a bot runtime session",
    description:
      "Creates a fresh scratchpad session by default. Pass `attachTo` to link the session to a new thread under an existing scratchpad the bot already has access to instead. An identity that is already linked resumes its existing link in either mode; compare the returned `rootStreamId` and `activeStreamId` with the request to tell the two apart.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: createRuntimeSessionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(runtimeSessionLinkSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/owner-e2e-key",
    operationId: "getBotOwnerE2eKey",
    summary: "Get the bot owner's active encryption public key",
    description:
      "The bot owner's active UIK (key id + base64 X25519 public key). A sealed harness fetches this before creating an end-to-end-encrypted session so it can wrap the generation-0 stream key to the owner. 404 when the owner has not set up encryption.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    responseSchema: dataEnvelope(ownerE2eKeySchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/e2e/key-wraps",
    operationId: "provisionStreamE2eKeyWraps",
    summary: "Provision the generation-0 key wraps for a harness-created encrypted scratchpad",
    description:
      "Phase two of harness-created E2E scratchpads: stores the stream-key wraps (owner UIK + the harness's own BIK) minted against the stream id returned by session create. Bot-actor-only, current generation only, and only while the generation has no wraps. Slots are immutable, so a replay cannot splice keys.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "streamId", in: "path", required: true, schema: { type: "string" }, description: "Stream ID" },
    ],
    requestSchema: provisionSessionKeyWrapsSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(provisionedWrapsSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions/rename",
    operationId: "renameBotRuntimeSession",
    summary: "Rename the scratchpad linked to a bot runtime session",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: renameRuntimeSessionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(renamedRuntimeSessionLinkSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions/rebind",
    operationId: "rebindBotRuntimeSession",
    summary: "Move an existing bot runtime session link to a new runtime instance id",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: rebindRuntimeSessionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(runtimeSessionLinkSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions/end",
    operationId: "endBotRuntimeSession",
    summary: "End the runtime session link on purpose",
    description:
      "Ends the link without archiving any stream and frees the runtime identity for reuse. Cancels any pending invocation still routed at this runtime session, except the one named by `exceptInvocationId` so the command that ends the link can finish reporting on it.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: endRuntimeSessionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(endedRuntimeSessionLinkSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions/startable",
    operationId: "listStartableBotRuntimeSessions",
    summary: "List the sessions a session starter must start",
    description:
      "The calling bot's scratchpad sessions that Threa linked for the session starter `starterInstanceId` and that no runtime has started yet. Start a process with each entry's `instanceId` and `runtimeSessionId`; once it posts presence, the entry leaves this list.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: listStartableRuntimeSessionsSchema,
    requestIn: "query",
    responseSchema: dataArrayEnvelope(startableRuntimeSessionSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions/start-failed",
    operationId: "failBotRuntimeSessionStart",
    summary: "Report that a session could not be started",
    description:
      "Ends a session Threa linked for a session starter that no runtime has started, cancels the turns waiting on it and shows `message` to the scratchpad's owner. 404 for any other session; refused with 409 `RUNTIME_SESSION_STARTED` once a runtime has posted presence for the session.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: failRuntimeSessionStartSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(endedRuntimeSessionLinkSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-runtime/sessions/brief",
    operationId: "briefBotRuntimeSession",
    summary: "Brief the linked runtime session with a prompt",
    description:
      "Creates the invocation that delivers a prompt as a turn to the linked runtime session. The turn is sourced from the thread's anchor message and answered into the thread, so the brief writes no message of its own. That anchor is the brief's identity: repeating a brief with the same prompt returns the invocation already in flight, and a different prompt for the same anchor is refused with 409.",
    tags: ["Bot runtimes"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: briefRuntimeSessionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(briefedRuntimeSessionSchema),
    canReturn404: true,
    successStatus: 201,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/adopt",
    operationId: "adoptBotRuntimeRun",
    summary: "Follow an existing runtime run",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: adoptRuntimeRunSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(
      z.union([
        z.object({
          status: z.literal("claimed"),
          invocation: claimedInvocationSchema.extend({
            trigger: z.literal("runtime-origin"),
            sourceMessageId: z.null(),
          }),
        }),
        z.object({ status: z.enum(["completed", "failed", "cancelled", "parked"]), invocationId: z.string() }),
      ])
    ),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/claim",
    operationId: "claimBotInvocation",
    summary: "Claim one pending bot invocation",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: claimInvocationSchema,
    requestIn: "body",
    responseSchema: z.object({ data: claimedInvocationSchema.nullable() }),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/renew",
    operationId: "renewBotInvocationClaim",
    summary: "Renew a claimed bot invocation",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
    ],
    requestSchema: renewInvocationClaimSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(renewedInvocationSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/progress",
    operationId: "reportBotInvocationProgress",
    summary: "Report a step of a claimed slash command",
    description:
      "Appends a progress step to the slash command the claimed invocation carries. The step renders inside the command's timeline entry while it runs; it is not a message. Refused with 409 when the invocation is not a slash command.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
    ],
    requestSchema: reportInvocationProgressSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invocationStatusSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/steps",
    operationId: "recordBotInvocationStep",
    summary: "Record a bot invocation trace step",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
    ],
    requestSchema: recordInvocationStepSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invocationStepSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/messages",
    operationId: "sendBotInvocationMessage",
    summary: "Post a message from a bot invocation",
    description:
      "Posts one plaintext message into the invocation's own response stream — progress notes and permission prompts mid-turn, follow-ups after the turn completed (a claim-bound completed invocation may still post; completion itself stays terminal and is never reopened). The claim decides the stream and the session the message is attributed to, so a harness never has to name either. Rejects end-to-end encrypted streams (use sealed-messages). Authenticated with the bot API key plus the claim's instanceId and claimToken; clientMessageId dedupes a retried post.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
    ],
    requestSchema: sendInvocationMessageSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invocationMessageSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/sealed-steps/started",
    operationId: "startBotInvocationSealedStep",
    summary: "Open an in-flight sealed bot invocation trace step",
    description:
      "Sealed variant of the trace-step start, for an owner-granted E2E bot harness: the content is ciphertext the server never decrypts. Authenticated with the per-claim callback token in the X-Threa-Callback-Token header.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
      callbackTokenHeaderParam,
    ],
    requestSchema: startSealedInvocationStepSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invocationStepSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/sealed-steps",
    operationId: "recordBotInvocationSealedStep",
    summary: "Finalize a sealed bot invocation trace step",
    description:
      "Sealed variant of the trace-step finalize, for an owner-granted E2E bot harness: sets the sealed content + completion on the step opened at sealed-steps/started (or inserts a completed row if the start was dropped). Authenticated with the per-claim callback token in the X-Threa-Callback-Token header.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
      callbackTokenHeaderParam,
    ],
    requestSchema: recordSealedInvocationStepSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invocationStepSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/sealed-messages",
    operationId: "sendBotInvocationSealedMessage",
    summary: "Post a sealed message from a sealed bot invocation",
    description:
      "Sealed variant of a bot message, for an owner-granted E2E bot harness: posts one sealed message (ciphertext the server never decrypts) into the claim's stream. Mid-turn that is a progress note, permission prompt, or early ack; after the turn completed it is a follow-up, which a callback-token-bound completed invocation may still post — completion itself stays terminal and is never reopened. The client-minted messageId binds the seal AAD and dedupes retries. Authenticated with the per-claim callback token in the X-Threa-Callback-Token header.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
      callbackTokenHeaderParam,
    ],
    requestSchema: sendSealedInvocationMessageSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(sealedMessageResultSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/sealed-complete",
    operationId: "completeBotInvocationSealed",
    summary: "Complete a sealed bot invocation",
    description:
      "Sealed variant of the completion, for an owner-granted E2E bot harness: persists the turn's final sealed reply (ciphertext the server never decrypts) or noResponse, flips the claim, and finalizes the agent session. A still-active claim may recover a session marked failed by orphan cleanup. Authenticated with the per-claim callback token in the X-Threa-Callback-Token header.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
      callbackTokenHeaderParam,
    ],
    requestSchema: completeSealedInvocationSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(sealedCompletedInvocationSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/complete",
    operationId: "completeBotInvocation",
    summary: "Complete a claimed bot invocation",
    description:
      "Closes the claim, posting the reply the body carries. Completing the `/done` command also archives the thread it ran in, when that thread is one the bot opened.",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
    ],
    requestSchema: completeInvocationSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(completedInvocationSchema).extend({ slots: slotMapSchema }),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bot-invocations/{invocationId}/fail",
    operationId: "failBotInvocation",
    summary: "Fail a claimed bot invocation",
    tags: ["Bot invocations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_INVOCATIONS_WRITE],
    parameters: [
      workspaceIdParam,
      { name: "invocationId", in: "path", required: true, schema: { type: "string" }, description: "Invocation ID" },
    ],
    requestSchema: failInvocationSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invocationStatusSchema),
    canReturn404: true,
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/delegations",
    operationId: "listDelegations",
    summary: "List open delegations",
    description:
      "List accessible delegations with status `open`. When `since` is provided, filters by `statusChangedAt`; returns newly created and reopened tasks whose availability changed after that instant.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_READ],
    parameters: [workspaceIdParam],
    requestSchema: listDelegationsQuerySchema,
    requestIn: "query",
    responseSchema: dataArrayEnvelope(delegationSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}",
    operationId: "getDelegation",
    summary: "Get a delegation",
    description:
      "Inspect an accessible delegation before claiming it. Returns its brief, context references, status, and current claim expiry, but never a claim token or other claim secret.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_READ],
    parameters: [workspaceIdParam, delegationIdParam],
    responseSchema: dataEnvelope(inspectedDelegationSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/claim",
    operationId: "claimDelegation",
    summary: "Claim an open or expired delegation",
    description:
      "Atomically claim an open delegation or a historical delegation still stored as `expired`. A matching idempotency key can re-key only the current unexpired claimed or running claim. Returns the brief, context references, and a cleartext claim token exactly once; send the token as X-Threa-Callback-Token on later lifecycle calls. Other non-open states return 409; a missing or inaccessible delegation returns 404.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam],
    requestSchema: claimDelegationSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(claimedDelegationSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/release",
    operationId: "releaseDelegation",
    summary: "Release a delegation claim",
    description:
      "Release an unexpired claimed or running delegation back to the open queue. Requires the per-claim token in X-Threa-Callback-Token. A missing, inaccessible, lapsed, stale, or replaced claim returns 404 without revealing which condition applied.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam, delegationTokenHeaderParam],
    responseSchema: dataEnvelope(delegationSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/heartbeat",
    operationId: "heartbeatDelegation",
    summary: "Renew a delegation claim",
    description:
      "Renew a live claim without changing the card status. Any HTTP client can call this endpoint directly while working; send the per-claim token in X-Threa-Callback-Token.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam, delegationTokenHeaderParam],
    responseSchema: dataEnvelope(delegationHeartbeatSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/status",
    operationId: "reportDelegationStatus",
    summary: "Report delegation progress",
    description:
      "Mark the delegation running and put a free-text progress note on its card (each report replaces the previous note; the claim TTL renews). Authenticated with the per-claim token in the X-Threa-Callback-Token header.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam, delegationTokenHeaderParam],
    requestSchema: reportDelegationStatusSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(delegationSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/complete",
    operationId: "completeDelegation",
    summary: "Complete a delegation",
    description:
      "Complete the claimed delegation. When `resultMarkdown` is provided, the result is posted as a reply in the thread anchored on the delegation card, in the same transaction as the completion; it is authored as the key's user (with via-API provenance) for a user-scoped key, or as the bot for a workspace key. The response then includes `resultMessageId` and `resultThreadId`, and the result enters the normal message pipeline so workspace memory can capture it. Without `resultMarkdown`, the response contains only the delegation summary and no result ids. Send the per-claim token in X-Threa-Callback-Token.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam, delegationTokenHeaderParam],
    requestSchema: completeDelegationSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(completedDelegationSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/fail",
    operationId: "failDelegation",
    summary: "Fail a delegation",
    description:
      "Mark the claimed delegation failed, recording why on its card. Authenticated with the per-claim token in the X-Threa-Callback-Token header.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam, delegationTokenHeaderParam],
    requestSchema: failDelegationSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(delegationSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/delegations/{delegationId}/request-access",
    operationId: "requestDelegationAccess",
    summary: "Request access to a delegation's stream",
    description:
      "For a workspace (bot) key that received the delegation:available nudge but cannot claim it (no channel grant): file an access request that renders as a card in the delegation's stream for a member to approve or deny. Returns already_granted (no card) when the bot already has access; otherwise the request is idempotent per (bot, stream). 404 for an unknown delegation id — the existence-hiding carve-out is scoped to ids the workspace bot plane already saw on the nudge. A user-scoped key gets 400 (USER_KEY_CANNOT_REQUEST_ACCESS): a user key's access follows its user, who should join the stream directly.",
    tags: ["Delegations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DELEGATIONS_WRITE],
    parameters: [workspaceIdParam, delegationIdParam],
    requestSchema: requestDelegationAccessSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(delegationAccessRequestSchema),
    canReturn404: true,
  },

  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/decisions",
    operationId: "createDecision",
    summary: "Ask the stream for a decision",
    description:
      "Post a decision card into the stream: a question the runtime cannot answer for itself, with the options a member picks from. Only a bot with a running session link or an in-flight invocation on that stream may open one (409 DECISION_REQUESTER_NOT_ACTIVE otherwise). The answer arrives on the bot socket as decision:resolved; an unanswered card past expiresInMs is cancelled and delivered as decision:cancelled with status expired.",
    tags: ["Decisions"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: createDecisionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(decisionSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/decisions/{id}/cancel",
    operationId: "cancelDecision",
    summary: "Cancel a decision request",
    description:
      "Withdraw an open decision card — the runtime no longer needs the answer. The card becomes cancelled in the stream. Already-resolved or already-cancelled cards return the current row unchanged.",
    tags: ["Decisions"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_WRITE],
    parameters: [workspaceIdParam, decisionIdParam],
    responseSchema: dataEnvelope(decisionSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/decisions/{id}",
    operationId: "getDecision",
    summary: "Get a decision request",
    description: "Read one decision card, including its resolution once a member has answered.",
    tags: ["Decisions"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.BOT_RUNTIME_READ],
    parameters: [workspaceIdParam, decisionIdParam],
    responseSchema: dataEnvelope(decisionSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/approvals/{approvalId}",
    operationId: "getApproval",
    summary: "Get an approval",
    description:
      "Poll a human approval that a gated call asked for. A gated operation called with a user key and no " +
      `\`${THREA_APPROVAL_HEADER}\` header answers 403 APPROVAL_REQUIRED with \`details.approvalId\` and ` +
      "`details.expiresAt`, and posts an Approve/Deny card to the key owner's system stream in Threa. Only that " +
      "user, signed in to Threa in a browser, can answer it; no API call can. Poll here until `status` leaves " +
      "`pending`. The first read after approval returns `token` once; later reads never show it again. Retry " +
      `the same call, with the same path, query and body, sending the token as the \`${THREA_APPROVAL_HEADER}\` ` +
      "header within 10 minutes of approval. The token works once, for this key and this exact request; any " +
      "other use answers 403 APPROVAL_INVALID. `denied` and `expired` are final: call again to ask anew. Only " +
      "the user key that asked can read an approval; 404 otherwise.",
    tags: ["Approvals"],
    scopes: [],
    parameters: [workspaceIdParam, approvalIdParam],
    responseSchema: dataEnvelope(approvalSchema),
    canReturn404: true,
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/streams",
    operationId: "listStreams",
    summary: "List streams",
    description: "List streams accessible to this API key, with optional type and text filters.",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ],
    parameters: [workspaceIdParam],
    requestSchema: listStreamsSchema,
    requestIn: "query",
    responseSchema: paginated(streamSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}",
    operationId: "getStream",
    summary: "Get a stream",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ],
    parameters: [workspaceIdParam, streamIdParam],
    responseSchema: dataEnvelope(streamSchema),
    canReturn404: true,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}",
    operationId: "updateStream",
    summary: "Set a stream's description",
    description:
      "Set the stream's description from markdown (parsed to rich text, same as message content). Send an empty string to clear it. User-scoped keys attribute the change to the key owner; workspace-scoped keys to the bot.",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: updateStreamSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(streamSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/archive",
    operationId: "archiveStream",
    summary: "Archive a stream",
    description:
      "Archive a stream — its scratchpads, channels and threads go read-only, and every thread beneath it is sealed with it. Open to the stream's creator and, for user-scoped keys, the creator of its access root; a workspace-scoped key archives only streams its own bot opened. Archiving an already-archived stream returns it unchanged.",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    responseSchema: dataEnvelope(streamSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/unarchive",
    operationId: "unarchiveStream",
    summary: "Unarchive a stream",
    description:
      "Reopen an archived stream. Same authority as archive. Clearing a stream's own flag does not lift an archived ancestor — the subtree stays sealed until that ancestor is reopened too. Unarchiving a live stream returns it unchanged.",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    responseSchema: dataEnvelope(streamSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/members",
    operationId: "listMembers",
    summary: "List stream members",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: listMembersSchema,
    requestIn: "query",
    responseSchema: paginated(memberSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams",
    operationId: "createStream",
    summary: "Create a channel or a DM",
    description:
      "`type: channel` creates a channel with the caller as its first member; `memberIds` outside the workspace are " +
      "dropped. Guests cannot create channels (403 CHANNEL_MANAGEMENT_FORBIDDEN) and the slug must be free (409). " +
      "`type: dm` opens the caller's direct message with `userId`, returning the existing one if it is already " +
      "open; 404 MEMBER_NOT_FOUND when that user is not in the workspace. Only a user key can call this " +
      "(403 USER_KEY_REQUIRED).",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: createStreamSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(streamSchema),
    successStatus: 201,
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/join",
    operationId: "joinStream",
    summary: "Join a channel",
    description:
      "Join a channel or doc the caller can read without being a member, such as a public channel. 404 when the " +
      "caller cannot see the stream, 403 NOT_PUBLIC_CHANNEL when it is visible but not joinable. Only a user key " +
      "can call this (403 USER_KEY_REQUIRED).",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    responseSchema: dataEnvelope(streamSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/members",
    operationId: "addStreamMember",
    summary: "Add a stream member",
    description:
      "Add a workspace user to a stream the caller can access; adding to a thread also adds them to its root. " +
      "Adding an existing member is a no-op. 400 for DMs and stream types that take no members. Only a user key " +
      "can call this (403 USER_KEY_REQUIRED).",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: addStreamMemberSchema,
    requestIn: "body",
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/members/{userId}",
    operationId: "removeStreamMember",
    summary: "Remove a stream member",
    description:
      "Remove a member, yourself included, from a stream the caller can access, and from every thread beneath it. " +
      "400 for DMs and when they are the only member. Needs `members:write`, as in the web app. Only a user key " +
      "can call this (403 USER_KEY_REQUIRED).",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_WRITE, WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, streamIdParam, userIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/e2e/key-wraps",
    operationId: "listStreamE2eKeyWraps",
    summary: "List the key wraps for an end-to-end-encrypted stream",
    description:
      "Every wrap of the stream's symmetric key, so a recipient can recover it and read the stream. A wrap is HPKE ciphertext addressed to one public key; open the one whose `recipientKeyId` you hold the private half of, then decrypt each message's `sealed.ciphertext` under the generation its envelope names. Threads inherit their root's key, so ask for the root. 400 when the stream is not encrypted.",
    tags: ["Streams"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.STREAMS_READ],
    parameters: [workspaceIdParam, streamIdParam],
    responseSchema: dataEnvelope(streamE2eKeyWrapsSchema),
    canReturn404: true,
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/messages",
    operationId: "listMessages",
    summary: "List messages in a stream",
    description: "Cursor-paginated message list. Use `before` or `after` sequence numbers.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: listMessagesSchema,
    requestIn: "query",
    responseSchema: z.object({
      data: z.array(messageSchema),
      hasMore: z.boolean(),
      slots: slotMapSchema,
    }),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/messages",
    operationId: "sendMessage",
    summary: "Send a message",
    description:
      "Send a message. Workspace-scoped keys send as a bot; user-scoped keys send on behalf of the key owner. " +
      'Optionally declare the message\'s conversation via `conversation`: `{intent: "new"}` starts a fresh ' +
      'conversation, `{intent: "existing", conversationId}` posts into one under the same root stream. ' +
      "In an end-to-end-encrypted stream send `sealed` in place of `content`: the body sealed under the " +
      "stream key from GET /streams/{streamId}/e2e/key-wraps. Sending the wrong one of the two is a 400 " +
      "(`E2E_STREAM_REQUIRES_CIPHERTEXT` / `E2E_PAYLOAD_REQUIRES_E2E_STREAM`); `conversation` is not " +
      "supported for a sealed body.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: sendMessageSchema,
    requestIn: "body",
    responseSchema: sendMessageResponseSchema,
    successStatus: 201,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/conversations",
    operationId: "listConversations",
    summary: "List conversations",
    description:
      "Cursor-paginated conversation feed across accessible streams, newest activity first. " +
      "Filter with `streamId` (scopes to that stream's root and its threads) and `status`. " +
      "Conversations in archived streams, and in threads sealed under an archived stream, are omitted unless `includeArchived=true`; their rows carry `archived: true`.",
    tags: ["Conversations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam],
    requestSchema: listConversationsSchema,
    requestIn: "query",
    responseSchema: paginated(conversationSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/streams/{streamId}/conversation-map",
    operationId: "getStreamConversationMap",
    summary: "Map a stream's conversations by day",
    description:
      "Every conversation of the stream and of its threads in one response, with no page limit, and for each local " +
      "day in `tz` how many of each conversation's messages were posted that day and which one to jump to. " +
      "Thread conversations the caller can read are included with their own `streamId`. Archived streams are mapped like any other. " +
      "403 `FORBIDDEN` when the caller cannot read the stream.",
    tags: ["Conversations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam, streamIdParam],
    requestSchema: getStreamConversationMapSchema,
    requestIn: "query",
    responseSchema: dataEnvelope(streamConversationMapSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/conversations/{conversationId}",
    operationId: "getConversation",
    summary: "Get a conversation",
    tags: ["Conversations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam, conversationIdParam],
    responseSchema: dataEnvelope(conversationSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/conversations/{conversationId}/messages",
    operationId: "listConversationMessages",
    summary: "List a conversation's messages",
    description:
      "The conversation's member messages in chronological order, cursor-paginated. Messages can span the " +
      "conversation's root stream and its threads; each message carries its own `streamId`.",
    tags: ["Conversations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam, conversationIdParam],
    requestSchema: listConversationMessagesSchema,
    requestIn: "query",
    responseSchema: paginated(messageSchema).extend({ slots: slotMapSchema }),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/messages/find-by-metadata",
    operationId: "findMessagesByMetadata",
    summary: "Find messages by metadata",
    description:
      "Find non-deleted messages whose `metadata` contains all the given key/value pairs (AND-containment). " +
      "Useful for dedup flows, e.g. 'has a message already been posted for this GitHub PR event?'.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam],
    requestSchema: findMessagesByMetadataSchema,
    requestIn: "body",
    responseSchema: dataArrayEnvelope(messageSchema).extend({ slots: slotMapSchema }),
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/messages/{messageId}",
    operationId: "updateMessage",
    summary: "Update a message",
    description: "Update a message you previously sent via API.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, messageIdParam],
    requestSchema: updateMessageSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(messageSchema).extend({ slots: slotMapSchema }),
    canReturn404: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/messages/{messageId}",
    operationId: "deleteMessage",
    summary: "Delete a message",
    description: "Delete a message you previously sent via API.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, messageIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "put",
    path: "/api/v1/workspaces/{workspaceId}/messages/{messageId}/reactions/{emoji}",
    operationId: "addMessageReaction",
    summary: "Add a reaction",
    description:
      "React to a message with an emoji as the key's actor (the bot for a bot key, the owner for a user key). Idempotent.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, messageIdParam, emojiParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/messages/{messageId}/reactions/{emoji}",
    operationId: "removeMessageReaction",
    summary: "Remove a reaction",
    description: "Remove the key's actor's reaction from a message. Idempotent.",
    tags: ["Messages"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, messageIdParam, emojiParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/users",
    operationId: "listUsers",
    summary: "List workspace users",
    description: "List users in the workspace with optional text search and cursor pagination.",
    tags: ["Users"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.USERS_READ],
    parameters: [workspaceIdParam],
    requestSchema: listUsersSchema,
    requestIn: "query",
    responseSchema: paginated(userSchema),
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/emojis",
    operationId: "listEmojis",
    summary: "List emoji",
    description:
      "The emoji this workspace offers, native and custom, ordered by shortcode with cursor pagination. `type` " +
      "narrows to `native` or `custom`. `query` matches shortcodes, aliases and search keywords, case-insensitively " +
      "and with or without colons. Use an entry's `shortcode` in message markdown or as a reaction.",
    tags: ["Emoji"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam],
    requestSchema: listEmojisSchema,
    requestIn: "query",
    responseSchema: paginated(emojiSchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/me/most-used-emojis",
    operationId: "listMyMostUsedEmojis",
    summary: "List my most-used emoji",
    description:
      "The emoji the key's owner uses most in their recent messages and reactions, most-used first. Usage under " +
      "any of an emoji's shortcodes counts towards it; ties go by shortcode. Only emoji the owner has used appear, and " +
      "only the owner's own usage counts. `type` and `query` filter as in `listEmojis`. One page of at most `limit` " +
      "entries: there is no cursor, and `after` is a validation error. User-scoped keys only: a bot-scoped key gets " +
      "403 `USER_KEY_REQUIRED`.",
    tags: ["Emoji"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
    parameters: [workspaceIdParam],
    requestSchema: listMyMostUsedEmojisSchema,
    requestIn: "query",
    responseSchema: dataArrayEnvelope(emojiSchema),
    canReturn404: true,
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/docs",
    operationId: "listDocs",
    summary: "List docs",
    description:
      "Docs the key can read across the workspace, newest first, with cursor pagination. `streamId` narrows to one host stream (404 when it is missing or the key cannot read it); `query` matches titles case-insensitively. Archived docs, and docs under archived hosts, appear only with `includeArchived=true`.",
    tags: ["Docs"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DOCS_READ],
    parameters: [workspaceIdParam],
    requestSchema: listDocsQuerySchema,
    requestIn: "query",
    responseSchema: paginated(docSchema.extend({ archived: z.boolean() })),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/docs/{docId}",
    operationId: "getDoc",
    summary: "Read a doc",
    description:
      "The doc as markdown with a `<!-- blk_… -->` marker line before each block; block ids anchor edits. " +
      "404 when the doc is missing, archived, or out of the key's reach.",
    tags: ["Docs"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DOCS_READ],
    parameters: [workspaceIdParam, docIdParam],
    responseSchema: dataEnvelope(docBodySchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/docs",
    operationId: "createDoc",
    summary: "Create a doc",
    description:
      "Create a doc under the host stream identified by `streamId` (a channel, scratchpad, DM, or another doc), as the key's actor (user keys as the owner, workspace keys as the bot). " +
      "Without `streamId` the doc is top-level: private unless `visibility` says otherwise, with the key's user" +
      " as its only member. Only a user key that may manage channels creates one (403 " +
      "DOC_TOP_LEVEL_REQUIRES_USER for a workspace key, CHANNEL_MANAGEMENT_FORBIDDEN for a guest). A hosted doc" +
      " takes its host's visibility (400 DOC_VISIBILITY_INHERITED when `visibility` comes with `streamId`). An optional `markdown` body is the first write and needs a `reason`; the " +
      "host must accept writes from the key (403 STREAM_READ_ONLY otherwise). 400 DOC_HOST_TYPE_INVALID when " +
      "the stream type cannot host docs. When the body cannot be applied after the doc exists, " +
      "DOC_CREATE_INCOMPLETE carries the new doc's id.",
    tags: ["Docs"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DOCS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: createDocSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(docBodySchema),
    successStatus: 201,
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/docs/{docId}/edits",
    operationId: "editDoc",
    summary: "Edit a doc by text anchors",
    description:
      "Replace exact text inside blocks: each edit's `old` must match once, within `blockId` when given or " +
      "anywhere in the doc otherwise. Trailing whitespace and surrounding blank lines are ignored. All edits apply together or none do; a miss is 409 " +
      "(DOC_EDIT_TEXT_NOT_FOUND, DOC_EDIT_TEXT_AMBIGUOUS or DOC_SECTION_NOT_FOUND) whose `details.scope.markdown` " +
      "is the current text to retry against. `reason` is shown on the host's timeline.",
    tags: ["Docs"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DOCS_WRITE],
    parameters: [workspaceIdParam, docIdParam],
    requestSchema: editDocSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(docEditSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/docs/{docId}/sections/{blockId}/comments",
    operationId: "commentOnDocSection",
    summary: "Comment on a doc block",
    description:
      "Post a message into the block's comment thread as the key's actor, creating the thread on the first " +
      "comment. A retry with the same `clientMessageId` returns the first message in the same thread. 404 " +
      "DOC_SECTION_NOT_FOUND when the doc has no such block, 404 NOT_FOUND when the doc is missing or out of " +
      "the key's reach; 403 STREAM_READ_ONLY when the doc is archived or the key cannot write its threads.",
    tags: ["Docs"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DOCS_READ, WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, docIdParam, blockIdParam],
    requestSchema: commentOnDocSectionSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(docCommentSchema),
    successStatus: 201,
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/docs/{docId}/move",
    operationId: "moveDoc",
    summary: "Move a doc to another stream",
    description:
      "Re-host the doc, its child docs and block comment threads under `toStreamId`; they take that stream's access, and " +
      "share grants carried by messages stay. A null `toStreamId` lifts the doc to the top level with " +
      "`visibility` (private by default) and the key's user as its only member; nesting a top-level doc drops " +
      "its members. Only a user key lifts a doc (403 DOC_TOP_LEVEL_REQUIRES_USER). Only the doc's creator or a " +
      "workspace admin may move it (403 DOC_MOVE_FORBIDDEN): a user key acts as its user, and a workspace key " +
      "acts as its bot, so it may move only docs that bot created. The key must also write the doc and the " +
      "target (403 STREAM_READ_ONLY). 404 NOT_FOUND when the key cannot read the doc or the target. " +
      "`fromStreamId` is the host the caller saw (null for the top level); 409 DOC_MOVED_CONCURRENTLY when the " +
      "doc has moved since. 400 DOC_HOST_TYPE_INVALID or DOC_E2E_HOST_NOT_ALLOWED for a target that cannot host" +
      " docs. 400 DOC_MOVE_CYCLE when the target is the doc itself or a descendant. Moving to the current host changes nothing.",
    tags: ["Docs"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.DOCS_WRITE],
    parameters: [workspaceIdParam, docIdParam],
    requestSchema: moveDocSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(docSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/audit",
    operationId: "listAuditEvents",
    summary: "List audit events",
    description:
      "The workspace access log, newest first, with cursor pagination. A key whose principal holds `workspace:admin` " +
      "sees every row; any other key sees only rows where its user (or bot) is the actor or the user acted for. " +
      "`ip` and `userAgent` are present only on rows where the caller is the actor. `from` is inclusive, `to` exclusive.",
    tags: ["Audit"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.AUDIT_READ],
    parameters: [workspaceIdParam],
    requestSchema: listAuditEventsSchema,
    requestIn: "query",
    responseSchema: paginated(auditEventSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/labels",
    operationId: "listLabels",
    summary: "List labels",
    description: "The key actor's labels (every label is private to its owner) and their resource assignments.",
    tags: ["Labels"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.LABELS_READ],
    parameters: [workspaceIdParam],
    responseSchema: dataEnvelope(labelCatalogSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/labels",
    operationId: "createLabel",
    summary: "Create or update a label by name",
    description:
      "Find-or-create a label owned by the key actor (a user or a bot), keyed by its name. Posting an " +
      "existing name returns that label and applies any appearance fields supplied; labels are identified " +
      "by their text, so this is idempotent.",
    tags: ["Labels"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: createLabelSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(labelSchema),
    successStatus: 201,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/labels/assignments",
    operationId: "assignLabel",
    summary: "Apply a label to a resource by name",
    description:
      "Attach a label to a resource the key actor can reach, identifying the label by its text: the label " +
      "is found-or-created for the actor, then assigned. `resourceType` is the polymorphic target (`stream` " +
      "today) so the same endpoint labels any future resource without a wire change.",
    tags: ["Labels"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: assignLabelByNameSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(labelAssignmentResultSchema),
    successStatus: 201,
    canReturn404: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/labels/assignments",
    operationId: "unassignLabel",
    summary: "Remove a label from a resource by name",
    description: "Remove the key actor's assignment of a label (identified by its text) from a resource.",
    tags: ["Labels"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: unassignLabelByNameSchema,
    requestIn: "query",
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/labels/{labelId}",
    operationId: "updateLabel",
    summary: "Update a label",
    description: "Update a label the key actor created.",
    tags: ["Labels"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE],
    parameters: [workspaceIdParam, labelIdParam],
    requestSchema: updateLabelSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(labelSchema),
    canReturn404: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/labels/{labelId}",
    operationId: "deleteLabel",
    summary: "Delete a label",
    description: "Archive a label the key actor created and remove its assignments.",
    tags: ["Labels"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.LABELS_WRITE],
    parameters: [workspaceIdParam, labelIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/invitations",
    operationId: "listInvitations",
    summary: "List invitations",
    description: "Every email invitation and invitation link in the workspace, any status. Never returns link tokens.",
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam],
    responseSchema: dataArrayEnvelope(invitationSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/invitations",
    operationId: "createInvitations",
    summary: "Invite people by email",
    description:
      "Email an invitation to each address, as the key's user. Addresses that already belong to a member or have a " +
      "pending invitation are skipped and listed in `skipped` with the reason. Only a user key can invite (403 " +
      "USER_KEY_REQUIRED). Inviting as admin needs human approval when called with a user key: the first call " +
      "answers 403 APPROVAL_REQUIRED with `details.approvalId`; poll getApproval for the token, then retry with it " +
      `in the \`${THREA_APPROVAL_HEADER}\` header.`,
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, approvalHeaderParam],
    requestSchema: createInvitationsSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(
      z.object({
        sent: z.array(invitationSchema),
        skipped: z.array(z.object({ email: z.string(), reason: z.enum(["already_user", "pending_invitation"]) })),
      })
    ),
    successStatus: 201,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/invitations/links",
    operationId: "createInvitationLink",
    summary: "Create an invitation link",
    description:
      "A shareable link that lets people join as members. `token` is returned only here; the join URL is " +
      "`/join/{token}` on the Threa web app. Only a user key can create one (403 USER_KEY_REQUIRED).",
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam],
    requestSchema: createInvitationLinkSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(z.object({ invitation: invitationSchema, token: z.string() })),
    successStatus: 201,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/invitations/{invitationId}",
    operationId: "updateInvitationLink",
    summary: "Update an invitation link",
    description:
      "Change a link's use limit or expiry. 409 INVITATION_NOT_EDITABLE when the invitation is not a pending link.",
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, invitationIdParam],
    requestSchema: updateInvitationLinkSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(invitationSchema),
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/invitations/{invitationId}/revoke",
    operationId: "revokeInvitation",
    summary: "Revoke an invitation",
    description: "Revoke a pending invitation or link. 404 NOT_FOUND when it is not pending in this workspace.",
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, invitationIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/invitations/{invitationId}/resend",
    operationId: "resendInvitation",
    summary: "Resend an email invitation",
    description:
      "Send a pending email invitation again with a fresh expiry. 404 NOT_FOUND when it is not a pending invitation " +
      "in this workspace.",
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, invitationIdParam],
    responseSchema: dataEnvelope(invitationSchema),
    canReturn404: true,
  },
  {
    method: "put",
    path: "/api/v1/workspaces/{workspaceId}/users/{userId}/role",
    operationId: "changeMemberRole",
    summary: "Change a member's role",
    description:
      "Set a member's workspace role. Only owners grant, change or remove the owner role (403 OWNER_ACTION); an " +
      "owner cannot demote themselves (422 SELF_DEMOTE) and a workspace keeps at least one owner (422 LAST_OWNER). " +
      "409 USER_UNCLAIMED when the user has not claimed their account. Making someone an admin or owner needs human approval when called with a user key: the first call " +
      "answers 403 APPROVAL_REQUIRED with `details.approvalId`; poll getApproval for the token, then retry with it " +
      `in the \`${THREA_APPROVAL_HEADER}\` header.`,
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, userIdParam, approvalHeaderParam],
    requestSchema: changeMemberRoleSchema,
    requestIn: "body",
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/users/{userId}",
    operationId: "removeMember",
    summary: "Remove a member",
    description:
      "Remove a member from the workspace. Only owners remove an owner (403 OWNER_ACTION); nobody removes " +
      "themselves (422 SELF_DEMOTE) and a workspace keeps at least one owner (422 LAST_OWNER). 409 USER_UNCLAIMED " +
      "when the user has not claimed their account. Needs human approval when called with a user key: the first call answers " +
      "403 APPROVAL_REQUIRED with `details.approvalId`; poll getApproval for the token, then retry with it in the " +
      `\`${THREA_APPROVAL_HEADER}\` header.`,
    tags: ["Members"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
    parameters: [workspaceIdParam, userIdParam, approvalHeaderParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/integrations",
    operationId: "listIntegrations",
    summary: "List integrations",
    description:
      "Every GitHub and Linear installation in the workspace as one list, each with its `id`, `provider` and " +
      "`status`; sync or disconnect one by that `id`. `providers` says whether this Threa deployment has an app " +
      "set up for each provider; nothing can be connected to an unconfigured one. Never returns tokens.",
    tags: ["Integrations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
    parameters: [workspaceIdParam],
    responseSchema: dataEnvelope(integrationListSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/integrations/{provider}",
    operationId: "getIntegration",
    summary: "Get an integration",
    description:
      "Connection status of one provider. GitHub lists every installation (one per GitHub account); Linear has " +
      "at most one connection. Never returns tokens.",
    tags: ["Integrations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
    parameters: [workspaceIdParam, integrationProviderParam],
    responseSchema: dataEnvelope(integrationStatusSchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/integrations/{provider}/install-url",
    operationId: "createIntegrationInstallUrl",
    summary: "Create an integration install URL",
    description:
      "A URL to the provider's consent screen. The provider needs a human: hand the URL to the key's user, who " +
      "opens it in a browser where they are signed in to Threa. The URL is bound to that user and expires after " +
      "10 minutes; the callback refuses anyone else, and refuses the user once they no longer hold " +
      "`workspace:admin`. Only a user key can create one (403 USER_KEY_REQUIRED). 503 when the deployment has " +
      "no app set up for the provider.",
    tags: ["Integrations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
    parameters: [workspaceIdParam, integrationProviderParam],
    responseSchema: dataEnvelope(z.object({ installUrl: z.string() })),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/integrations/installations/{integrationId}/sync",
    operationId: "syncIntegration",
    summary: "Sync an integration",
    description:
      "Refresh a GitHub installation's repository list from GitHub and return the installation. Linear " +
      "installations have nothing to sync: 400 INTEGRATION_SYNC_UNSUPPORTED. 404 NOT_FOUND when the id is not " +
      "an installation in this workspace. 409 when the installation is gone on GitHub or was disconnected mid-sync.",
    tags: ["Integrations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
    parameters: [workspaceIdParam, integrationIdParam],
    responseSchema: dataEnvelope(githubIntegrationSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/integrations/installations/{integrationId}",
    operationId: "deleteIntegration",
    summary: "Disconnect an integration",
    description:
      "Disconnect one installation; for Linear this also revokes its token. The installation stays listed as " +
      "`inactive`, and disconnecting it again succeeds. 404 NOT_FOUND when the id is not an installation in " +
      "this workspace. Needs human approval when called with a user key: the first call answers 403 " +
      "APPROVAL_REQUIRED with `details.approvalId`; poll getApproval for the token, then retry with it in the " +
      `\`${THREA_APPROVAL_HEADER}\` header.`,
    tags: ["Integrations"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
    parameters: [workspaceIdParam, integrationIdParam, approvalHeaderParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/me/api-keys",
    operationId: "listUserApiKeys",
    summary: "List my API keys",
    description:
      "Every personal API key of the key's user in this workspace, revoked ones included. Never returns key values. " +
      "Only a user key can call this (403 USER_KEY_REQUIRED).",
    tags: ["API keys"],
    scopes: [],
    parameters: [workspaceIdParam],
    responseSchema: dataArrayEnvelope(userApiKeySchema),
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/me/api-keys",
    operationId: "createUserApiKey",
    summary: "Create an API key",
    description:
      "Create a personal API key for the key's user. `value` is returned only here; store it, it is never shown " +
      "again. A key created with an API key may hold only scopes the calling key holds (403 SCOPE_NOT_HELD), must " +
      "expire (400 EXPIRY_REQUIRED), and must expire no later than the calling key (400 EXPIRY_AFTER_CALLING_KEY). " +
      "Revoking the calling key later revokes this one too. A key with an admin scope must expire within 90 days, " +
      "and creating one with a user key needs human approval: the first call answers 403 APPROVAL_REQUIRED with " +
      "`details.approvalId`; poll getApproval for the token, then retry with it in the " +
      `\`${THREA_APPROVAL_HEADER}\` header.`,
    tags: ["API keys"],
    scopes: [],
    parameters: [workspaceIdParam, approvalHeaderParam],
    requestSchema: createApiKeySchema,
    requestIn: "body",
    responseSchema: dataEnvelope(z.object({ key: userApiKeySchema, value: z.string() })),
    successStatus: 201,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/me/api-keys/{keyId}",
    operationId: "updateUserApiKey",
    summary: "Update an API key",
    description:
      "Change a personal key's scopes, its API version pin, or both. With a user key, the new scopes must be held " +
      "by the calling key (403 SCOPE_NOT_HELD) and the updated key must expire no later than the calling key " +
      "(400 EXPIRY_AFTER_CALLING_KEY); granting an admin scope needs human approval, as for createUserApiKey. " +
      "A user key can only update itself and the keys it created, directly or further down. 404 NOT_FOUND when " +
      "the key is not an active key of this user, or is out of the calling key's reach.",
    tags: ["API keys"],
    scopes: [],
    parameters: [workspaceIdParam, keyIdParam, approvalHeaderParam],
    requestSchema: updateApiKeySchema,
    requestIn: "body",
    responseSchema: dataEnvelope(userApiKeySchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/me/api-keys/{keyId}/revoke",
    operationId: "revokeUserApiKey",
    summary: "Revoke an API key",
    description:
      "Revoke a personal key, and with it every key it created, and every key those created, at once. A user key " +
      "can only revoke itself and the keys it created, directly or further down. 404 NOT_FOUND when the key is " +
      "not this user's or is out of the calling key's reach; 400 ALREADY_REVOKED when it already is.",
    tags: ["API keys"],
    scopes: [],
    parameters: [workspaceIdParam, keyIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots",
    operationId: "createBot",
    summary: "Create a bot",
    description:
      "Create a shared bot (needs bots:create:shared) or a personal bot owned by the key's user (needs " +
      "bots:create:personal); 403 FORBIDDEN otherwise. 409 DUPLICATE_SLUG when another bot has the slug.",
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam],
    requestSchema: createBotSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(botSchema),
    successStatus: 201,
    canReturn409: true,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}",
    operationId: "updateBot",
    summary: "Update a bot",
    description: `Change a bot's name, slug, description, avatar emoji, traits or readsAsOwner. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam],
    requestSchema: updateBotSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(botSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/archive",
    operationId: "archiveBot",
    summary: "Archive a bot",
    description:
      `Archive a bot and revoke all its keys and stream access. ${BOT_MANAGEMENT_RULE} Needs human approval when ` +
      "called with a user key: the first call answers 403 APPROVAL_REQUIRED with `details.approvalId`; poll " +
      `getApproval for the token, then retry with it in the \`${THREA_APPROVAL_HEADER}\` header.`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam, approvalHeaderParam],
    responseSchema: dataEnvelope(botSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/restore",
    operationId: "restoreBot",
    summary: "Restore an archived bot",
    description: `Restore an archived bot; its old keys stay revoked. 409 DUPLICATE_SLUG when another bot took its slug. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam],
    responseSchema: dataEnvelope(botSchema),
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/keys",
    operationId: "listBotKeys",
    summary: "List a bot's API keys",
    description: `Every API key of the bot, revoked ones included. Never returns key values. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam],
    responseSchema: dataArrayEnvelope(botApiKeySchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/keys",
    operationId: "createBotKey",
    summary: "Create a bot API key",
    description:
      "Create an API key the bot acts with. `value` is returned only here. A bot key never holds admin scopes. " +
      "Created with a user key, it may hold only scopes the calling key holds (403 SCOPE_NOT_HELD) and must expire " +
      "(400 EXPIRY_REQUIRED) no later than the calling key (400 EXPIRY_AFTER_CALLING_KEY). 409 BOT_ARCHIVED for an " +
      `archived bot. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam],
    requestSchema: createApiKeySchema,
    requestIn: "body",
    responseSchema: dataEnvelope(z.object({ key: botApiKeySchema, value: z.string() })),
    successStatus: 201,
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/keys/{keyId}",
    operationId: "updateBotKey",
    summary: "Update a bot API key",
    description:
      "Change a bot key's scopes, its API version pin, or both. With a user key, the new scopes must be held by the " +
      "calling key (403 SCOPE_NOT_HELD) and the bot key must expire no later than the calling key (400 " +
      `EXPIRY_AFTER_CALLING_KEY). ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam, keyIdParam],
    requestSchema: updateApiKeySchema,
    requestIn: "body",
    responseSchema: dataEnvelope(botApiKeySchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/keys/{keyId}/revoke",
    operationId: "revokeBotKey",
    summary: "Revoke a bot API key",
    description: `400 ALREADY_REVOKED when the key already is. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam, keyIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/streams",
    operationId: "listBotStreamGrants",
    summary: "List the streams a bot can access",
    description: `The streams the bot was granted access to. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam],
    responseSchema: dataArrayEnvelope(botStreamGrantSchema),
    canReturn404: true,
  },
  {
    method: "put",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/streams/{streamId}",
    operationId: "grantBotStreamAccess",
    summary: "Grant a bot access to a stream",
    description:
      "Give the bot access to a stream; for a thread, access goes to its root stream. A personal bot only gets " +
      `streams its owner is a member of (403 FORBIDDEN). ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam, streamIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "delete",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/streams/{streamId}",
    operationId: "revokeBotStreamAccess",
    summary: "Remove a bot's access to a stream",
    description: BOT_MANAGEMENT_RULE,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam, streamIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/webhooks",
    operationId: "listBotWebhooks",
    summary: "List a bot's incoming webhooks",
    description: `Every incoming webhook of the bot, revoked ones included. Never returns secrets. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam],
    responseSchema: dataArrayEnvelope(incomingWebhookSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/webhooks",
    operationId: "createBotWebhook",
    summary: "Create an incoming webhook",
    description:
      "A URL that posts into one stream as the bot. `secret` is returned only here. The stream must be one the " +
      `caller can access (404 NOT_FOUND otherwise). 409 BOT_ARCHIVED for an archived bot. Needs messages:write, ` +
      `since the webhook posts messages. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, botIdParam],
    requestSchema: createBotWebhookSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(z.object({ webhook: incomingWebhookSchema, secret: z.string() })),
    successStatus: 201,
    canReturn404: true,
    canReturn409: true,
  },
  {
    method: "patch",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/webhooks/{hookId}",
    operationId: "updateBotWebhook",
    summary: "Update an incoming webhook",
    description: `Rename a webhook or point it at another stream the caller can access. Needs messages:write, since the webhook posts messages. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_WRITE],
    parameters: [workspaceIdParam, botIdParam, hookIdParam],
    requestSchema: updateBotWebhookSchema,
    requestIn: "body",
    responseSchema: dataEnvelope(incomingWebhookSchema),
    canReturn404: true,
  },
  {
    method: "post",
    path: "/api/v1/workspaces/{workspaceId}/bots/{botId}/webhooks/{hookId}/revoke",
    operationId: "revokeBotWebhook",
    summary: "Revoke an incoming webhook",
    description: `400 ALREADY_REVOKED when the webhook already is. ${BOT_MANAGEMENT_RULE}`,
    tags: ["Bots"],
    scopes: [],
    parameters: [workspaceIdParam, botIdParam, hookIdParam],
    responseSchema: z.void(),
    successStatus: 204,
    canReturn404: true,
  },

  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/me",
    operationId: "getMe",
    summary: "Get the authenticated principal",
    description:
      "Returns a discriminated union describing the authenticated principal: the API-key owner " +
      '(`kind: "user"`) or the bot whose key is in use (`kind: "bot"`). Also reports the key\'s API version ' +
      "pin, the version this request resolved to, and the supported versions. Used by clients (e.g. the " +
      "OpenClaw channel plugin) to verify their key and discover their identity after pairing.",
    tags: ["Identity"],
    scopes: [],
    parameters: [workspaceIdParam],
    responseSchema: dataEnvelope(principalSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/me/bots",
    operationId: "listMyBots",
    summary: "List my personal bots",
    description:
      "For user-scoped keys: lists the authenticated user's personal bots, optionally filtered by trait. " +
      "Used by the frontend to enumerate quick-switcher commands. Bot-scoped keys receive 403.",
    tags: ["Identity"],
    scopes: [],
    parameters: [workspaceIdParam],
    requestSchema: listMyBotsSchema,
    requestIn: "query",
    responseSchema: dataArrayEnvelope(personalBotSchema),
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/me/e2e-key",
    operationId: "getMyE2eKey",
    summary: "Get my encryption key, including the sealed private half",
    description:
      "For user-scoped keys: the calling user's active UIK. Unlike the bot-facing owner key route, this " +
      "returns the passphrase-sealed private bundle too, so a client with nothing but an API key and the " +
      "passphrase can recover the private key and read the user's own sealed streams. Derive the KEK with " +
      "Argon2id over `kdfSalt`/`kdfParams`, then open `encryptedPrivateBundle`, laid out as " +
      "`[version (1 byte) | iv (12 bytes) | AES-GCM ciphertext]`. Bot-scoped keys receive 403. 404 when the " +
      "user has not set up encryption (`E2E_KEY_NOT_FOUND`) or unlocks it without a passphrase " +
      "(`E2E_PASSPHRASE_NOT_SET`).",
    tags: ["Identity"],
    scopes: [],
    parameters: [workspaceIdParam],
    responseSchema: dataEnvelope(myE2eKeySchema),
    canReturn404: true,
  },
  {
    method: "get",
    path: "/api/v1/workspaces/{workspaceId}/models",
    operationId: "listModels",
    summary: "List models",
    description:
      "The chat models this workspace can see, in registry order, each with its tier, recommendation rank, " +
      "successor, price and whether the workspace can use it. Models the workspace can never run (its residency " +
      "rules or this deployment's providers exclude them) are left out; premium and plan-locked models are " +
      "listed with the `access` that says why they cannot be used yet.",
    tags: ["Models"],
    scopes: [],
    parameters: [workspaceIdParam],
    responseSchema: dataArrayEnvelope(modelCatalogEntrySchema),
  },
]

export {
  streamSchema,
  messageSchema,
  sealedEnvelopeSchema,
  streamE2eKeyWrapsSchema,
  conversationSchema,
  searchResultSchema,
  memberSchema,
  userSchema,
  principalSchema,
  attachmentSearchResultSchema,
  attachmentUploadSchema,
  attachmentDetailsSchema,
  attachmentUrlSchema,
  labelSchema,
  labelAssignmentResponseSchema,
  labelAssignmentResultSchema,
  labelCatalogSchema,
  errorSchema,
}

export type WireStream = z.infer<typeof streamSchema>
export type WireMessage = z.infer<typeof messageSchema>
export type WireSealedMessage = z.infer<typeof sealedMessageSchema>
export type WireStreamE2eKeyWraps = z.infer<typeof streamE2eKeyWrapsSchema>
export type WireSharedMessageSlot = z.infer<typeof sharedMessageSlotSchema>
export type WireSlotMap = z.infer<typeof slotMapSchema>
export type WireConversation = z.infer<typeof conversationSchema>
export type WireSearchResult = z.infer<typeof searchResultSchema>
export type WireMember = z.infer<typeof memberSchema>
export type WireUser = z.infer<typeof userSchema>
export type WireEmoji = z.infer<typeof emojiSchema>
export type WireAttachmentSearchResult = z.infer<typeof attachmentSearchResultSchema>
export type WireAttachmentUpload = z.infer<typeof attachmentUploadSchema>
export type WireAttachmentDetails = z.infer<typeof attachmentDetailsSchema>
export type WireAttachmentUrl = z.infer<typeof attachmentUrlSchema>
export type WireLabel = z.infer<typeof labelSchema>
export type WireLabelAssignment = z.infer<typeof labelAssignmentResponseSchema>
