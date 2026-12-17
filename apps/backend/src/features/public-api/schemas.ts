import { z } from "zod"
import { isValidIanaTimezone } from "@threahq/backend-common"
import { DOC_PUBLIC_MARKDOWN_MAX_CHARS, DOC_REASON_MAX_CHARS } from "../docs"
import {
  DECISION_BODY_MAX_CHARS,
  DECISION_EXTERNAL_REF_MAX_CHARS,
  DECISION_MAX_EXPIRES_IN_MS,
  DECISION_OPTIONS_MAX,
  DECISION_OPTION_ID_MAX_CHARS,
  DECISION_OPTION_LABEL_MAX_CHARS,
  DECISION_OPTION_TONES,
  DECISION_TITLE_MAX_CHARS,
  PHASED_STEP_TYPES,
  STEP_FRAME_PHASES,
} from "@threahq/types"
import {
  BOT_INVOCATION_CAPABILITIES,
  BOT_RUNTIME_KINDS,
  BOT_RUNTIME_STATUSES,
  BOT_TRAITS,
  BOT_TYPES,
  BotTypes,
  CONVERSATION_STATUSES,
  STREAM_TYPES,
  MEMORY_MODES,
  EXTRACTION_CONTENT_TYPES,
  AGENT_STEP_TYPES,
  SOURCE_TYPES,
  LABELABLE_RESOURCE_TYPES,
  STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH,
  EMOJI_TYPES,
  WORKSPACE_INTEGRATION_PROVIDERS,
  WORKSPACE_ASSIGNABLE_ROLES,
  WORKSPACE_INVITABLE_ROLES,
  WORKSPACE_ROLE_SLUGS,
  SLUG_PATTERN,
} from "@threahq/types"
import { messageMetadataSchema, messageMetadataFilterSchema, sealedBodySchema } from "../messaging"
import {
  botE2eKeyringFields,
  botIdentityKeyFields,
  bothOrNeitherBotIdentityKey,
  botRuntimeManifestSchema,
  visibilitySchema,
} from "../../lib/schemas"

const PUBLIC_SEARCH_MAX_LIMIT = 50
const PUBLIC_ATTACHMENT_SEARCH_MAX_LIMIT = 50

export const publicSearchSchema = z.object({
  query: z.string().min(1, "query is required"),
  semantic: z.boolean().optional().default(false),
  exact: z.boolean().optional().default(false),
  streams: z.array(z.string()).optional(),
  from: z.string().optional(),
  type: z.array(z.enum(STREAM_TYPES)).optional(),
  before: z.string().datetime().optional(),
  after: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(PUBLIC_SEARCH_MAX_LIMIT).optional().default(20),
})

export const startAttachmentUploadSchema = z.object({
  filename: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(255).default("application/octet-stream"),
  sizeBytes: z.number().int().positive(),
})

export const searchAttachmentsSchema = z.object({
  query: z.string().min(1).optional(),
  streams: z.array(z.string()).optional(),
  contentTypes: z.array(z.enum(EXTRACTION_CONTENT_TYPES)).optional(),
  limit: z.coerce.number().int().min(1).max(PUBLIC_ATTACHMENT_SEARCH_MAX_LIMIT).optional().default(20),
})

export const listStreamsSchema = z.object({
  type: z
    .union([z.enum(STREAM_TYPES), z.array(z.enum(STREAM_TYPES))])
    .optional()
    .transform((v) => (typeof v === "string" ? [v] : v)),
  query: z.string().optional(),
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  includeArchived: z.enum(["true", "false"]).optional(),
})

const LABEL_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/

export const createLabelSchema = z.object({
  name: z.string().min(1).max(100),
  color: z.string().regex(LABEL_COLOR_PATTERN, "color must be a #RRGGBB hex string").optional(),
  emoji: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
})

export const updateLabelSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    color: z.string().regex(LABEL_COLOR_PATTERN, "color must be a #RRGGBB hex string").optional(),
    emoji: z.string().max(64).nullable().optional(),
    description: z.string().max(500).nullable().optional(),
  })
  .refine(
    (d) => d.name !== undefined || d.color !== undefined || d.emoji !== undefined || d.description !== undefined,
    {
      message: "At least one field must be provided",
    }
  )

export const docIdParamSchema = z.object({
  docId: z.string().min(1).max(64),
})

export const labelIdParamSchema = z.object({
  labelId: z.string().min(1).max(64),
})

export const integrationProviderParamSchema = z.object({
  provider: z.enum(WORKSPACE_INTEGRATION_PROVIDERS),
})

export const integrationIdParamSchema = z.object({
  integrationId: z.string().min(1).max(64),
})

export const invitationIdParamSchema = z.object({
  invitationId: z.string().min(1).max(64),
})

export const userIdParamSchema = z.object({
  userId: z.string().min(1).max(64),
})

export const createInvitationsSchema = z.object({
  emails: z
    .array(z.string().email("Invalid email address"))
    .min(1, "At least one email is required")
    .max(20, "Maximum 20 emails per request"),
  role: z.enum(WORKSPACE_INVITABLE_ROLES).optional().default(WORKSPACE_ROLE_SLUGS.MEMBER),
})

const invitationMaxUsesSchema = z.number().int().positive().max(2_147_483_647).nullable().optional()

const isFutureOrUnset = (value: string | null | undefined) =>
  value === undefined || value === null || new Date(value).getTime() > Date.now()

export const createInvitationLinkSchema = z
  .object({
    role: z.literal(WORKSPACE_ROLE_SLUGS.MEMBER),
    note: z.string().trim().max(200).optional(),
    maxUses: invitationMaxUsesSchema,
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .strict()
  .refine((value) => isFutureOrUnset(value.expiresAt), { message: "expiresAt must be in the future" })

export const updateInvitationLinkSchema = z
  .object({
    maxUses: invitationMaxUsesSchema,
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .strict()
  .refine((value) => value.maxUses !== undefined || value.expiresAt !== undefined, {
    message: "Set maxUses, expiresAt or both",
  })
  .refine((value) => isFutureOrUnset(value.expiresAt), { message: "expiresAt must be in the future" })

export const changeMemberRoleSchema = z.object({
  role: z.enum(WORKSPACE_ASSIGNABLE_ROLES),
})

export const keyIdParamSchema = z.object({
  keyId: z.string().min(1).max(64),
})

export const botIdParamSchema = z.object({
  botId: z.string().min(1).max(64),
})

export const botKeyParamsSchema = botIdParamSchema.extend({
  keyId: z.string().min(1).max(64),
})

export const botStreamParamsSchema = botIdParamSchema.extend({
  streamId: z.string().min(1).max(64),
})

export const botWebhookParamsSchema = botIdParamSchema.extend({
  hookId: z.string().min(1).max(64),
})

export const createBotSchema = z
  .object({
    type: z.enum(BOT_TYPES).optional().default(BotTypes.SHARED),
    name: z.string().min(1).max(100),
    slug: z.string().min(1).max(50),
    description: z.string().max(500).nullable().optional(),
    avatarEmoji: z.string().nullable().optional(),
    traits: z.array(z.enum(BOT_TRAITS)).optional(),
    readsAsOwner: z.boolean().optional(),
  })
  .refine((data) => !data.readsAsOwner || data.type === BotTypes.PERSONAL, {
    message: "readsAsOwner requires a personal bot",
    path: ["readsAsOwner"],
  })

export const updateBotSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  slug: z.string().min(1).max(50).optional(),
  description: z.string().max(500).nullable().optional(),
  avatarEmoji: z.string().nullable().optional(),
  traits: z.array(z.enum(BOT_TRAITS)).optional(),
  readsAsOwner: z.boolean().optional(),
})

export const createBotWebhookSchema = z.object({
  name: z.string().trim().min(1, "name is required").max(100),
  streamId: z.string().min(1, "streamId is required"),
})

export const updateBotWebhookSchema = z
  .object({
    name: z.string().trim().min(1, "name is required").max(100).optional(),
    streamId: z.string().min(1).optional(),
  })
  .refine((data) => data.name !== undefined || data.streamId !== undefined, {
    message: "name or streamId is required",
  })

export const approvalIdParamSchema = z.object({
  approvalId: z.string().min(1).max(64),
})

export const assignLabelByNameSchema = z.object({
  name: z.string().min(1).max(100),
  color: z.string().regex(LABEL_COLOR_PATTERN, "color must be a #RRGGBB hex string").optional(),
  emoji: z.string().max(64).nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  resourceType: z.enum(LABELABLE_RESOURCE_TYPES),
  resourceId: z.string().min(1).max(64),
})

export const unassignLabelByNameSchema = z.object({
  name: z.string().min(1).max(100),
  resourceType: z.enum(LABELABLE_RESOURCE_TYPES),
  resourceId: z.string().min(1).max(64),
})

export const upsertPresenceSchema = z
  .object({
    runtimeKind: z.enum(BOT_RUNTIME_KINDS),
    instanceId: z.string().min(1).max(128),
    runtimeSessionId: z.string().min(1).max(256).optional(),
    displayName: z.string().max(100).optional(),
    status: z.enum(BOT_RUNTIME_STATUSES),
    acceptingInvocations: z.boolean(),
    capabilities: z.record(z.string(), z.unknown()).optional().default({}),
    manifest: botRuntimeManifestSchema.nullable().optional(),
    statusText: z.string().max(200).optional(),
    ...botIdentityKeyFields,
    ...botE2eKeyringFields,
  })
  .refine(bothOrNeitherBotIdentityKey, {
    message: "publicKey and publicKeyId must be provided together",
    path: ["publicKey"],
  })

export const createRuntimeSessionSchema = z
  .object({
    runtimeKind: z.enum(["pi-local", "claude-code-channel", "hermes", "t3code", "custom"]),
    instanceId: z.string().min(1).max(128),
    runtimeSessionId: z.string().min(1).max(256),
    displayName: z.string().min(1).max(100),
    localCwd: z.string().max(1000).optional(),
    memoryMode: z.enum(MEMORY_MODES).optional(),
    labelName: z.string().trim().min(1).max(100).regex(/\S/).optional(),
    description: z.string().max(STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH).optional(),
    e2e: z.object({ ownerKeyId: z.string().min(1).max(128) }).optional(),
    ifArchived: z.enum(["wait", "replace"]).optional(),
    ifMissing: z.enum(["create", "error"]).optional(),
    attachTo: z.object({ rootStreamId: z.string().min(1), anchorId: z.string().min(1) }).optional(),
  })
  .refine((data) => data.ifMissing !== "error" || data.ifArchived !== "replace", {
    message: 'ifMissing="error" cannot be combined with ifArchived="replace"',
    path: ["ifArchived"],
  })
  .refine(
    (data) =>
      !data.attachTo ||
      (data.description === undefined &&
        data.labelName === undefined &&
        data.memoryMode === undefined &&
        data.e2e === undefined &&
        data.ifArchived !== "replace" &&
        data.ifMissing !== "error"),
    {
      message:
        'attachTo cannot be combined with description, labelName, memoryMode, e2e, ifArchived="replace", or ifMissing="error"',
      path: ["attachTo"],
    }
  )

export const provisionSessionKeyWrapsSchema = z.object({
  keyGeneration: z.number().int().min(0),
  wraps: z
    .array(
      z.object({
        recipientKind: z.enum(["user", "bot"]),
        recipientKeyId: z.string().min(1).max(128),
        wrapEnc: z.base64().min(1),
        wrapCt: z.base64().min(1),
      })
    )
    .min(1)
    .max(4),
})

export const renameRuntimeSessionSchema = z.object({
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256),
  displayName: z.string().min(1).max(100),
})

export const rebindRuntimeSessionSchema = z.object({
  linkId: z.string().min(1).max(128),
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256),
  newInstanceId: z.string().min(1).max(128),
})

export const endRuntimeSessionSchema = z.object({
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256),
  exceptInvocationId: z.string().min(1).max(128).optional(),
})

export const listStartableRuntimeSessionsSchema = z.object({
  starterInstanceId: z.string().min(1).max(128),
})

export const failRuntimeSessionStartSchema = z.object({
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256),
  message: z.string().trim().min(1).max(2000),
})

export const briefRuntimeSessionSchema = z.object({
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256),
  content: z.string().min(1).max(50_000),
  thread: z.object({ anchorId: z.string().min(1).max(128), displayName: z.string().min(1).max(100) }).optional(),
})

export const adoptRuntimeRunSchema = z.object({
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256),
  responseStreamId: z.string().min(1).max(64),
  externalRunId: z.string().min(1).max(256),
  attachmentRequestId: z.string().min(1).max(256),
  claimTtlSeconds: z.number().int().min(15).max(300).optional().default(60),
})

export const claimInvocationSchema = z.object({
  runtimeKind: z.enum(BOT_RUNTIME_KINDS),
  instanceId: z.string().min(1).max(128),
  runtimeSessionId: z.string().min(1).max(256).optional(),
  supportedCapabilities: z.array(z.enum(BOT_INVOCATION_CAPABILITIES)).min(1),
  claimTtlSeconds: z.number().int().min(15).max(300).optional().default(60),
  responseStreamId: z.string().min(1).max(64).optional(),
  excludeResponseStreamIds: z.array(z.string().min(1).max(64)).max(32).optional(),
  invocationId: z.string().min(1).max(128).optional(),
})

export const renewInvocationClaimSchema = z.object({
  instanceId: z.string().min(1).max(128),
  claimToken: z.string().min(1).max(256),
  claimTtlSeconds: z.number().int().min(15).max(300).optional().default(60),
  knownSourceRevision: z.number().int().min(0).optional(),
  restartRequiredRevision: z.number().int().min(0).optional(),
})

export const sourceItemSchema = z.object({
  type: z.enum(SOURCE_TYPES).optional(),
  title: z.string().min(1).max(500),
  url: z.string().min(1).max(2000),
  snippet: z.string().max(2000).optional(),
})

const sealedStreamEnvelopeSchema = z.object({
  v: z.number(),
  keyGeneration: z.number().int().min(0),
  iv: z.base64().min(1),
  aad: z.base64().min(1),
})

export const completeInvocationSchema = z
  .object({
    instanceId: z.string().min(1).max(128),
    claimToken: z.string().min(1).max(256),
    sourceRevision: z.number().int().min(0).optional(),
    finalMessageMarkdown: z.string().min(1).max(50_000).optional(),
    noResponse: z.boolean().optional(),
    summary: z.string().min(1).max(500).optional(),
    sources: z.array(sourceItemSchema).max(50).optional(),
    metadata: messageMetadataSchema.optional(),
    sealedReply: z
      .object({
        messageId: z.string().min(1).max(128),
        ciphertext: z.base64().min(1),
        envelope: sealedStreamEnvelopeSchema,
      })
      .optional(),
  })
  .refine(
    (value) =>
      value.noResponse === true ||
      value.summary != null ||
      value.finalMessageMarkdown != null ||
      value.sealedReply != null,
    {
      message: "Either finalMessageMarkdown, sealedReply, summary, or noResponse is required",
      path: ["finalMessageMarkdown"],
    }
  )
  .refine((value) => !(value.finalMessageMarkdown != null && value.sealedReply != null), {
    message: "Provide finalMessageMarkdown or sealedReply, not both",
    path: ["sealedReply"],
  })

export const failInvocationSchema = z.object({
  instanceId: z.string().min(1).max(128),
  claimToken: z.string().min(1).max(256),
  errorMessage: z.string().min(1).max(1000),
})

export const reportInvocationProgressSchema = z.object({
  instanceId: z.string().min(1).max(128),
  claimToken: z.string().min(1).max(256),
  step: z.string().min(1).max(200),
})

export const sendInvocationMessageSchema = z.object({
  instanceId: z.string().min(1).max(128),
  claimToken: z.string().min(1).max(256),
  content: z.string().min(1).max(50_000),
  clientMessageId: z.string().min(1).max(128).optional(),
  metadata: messageMetadataSchema.optional(),
})

export const recordInvocationStepSchema = z
  .object({
    instanceId: z.string().min(1).max(128),
    claimToken: z.string().min(1).max(256),
    stepType: z.enum(AGENT_STEP_TYPES),
    content: z.string().min(1).max(10_000),
    statusText: z.string().max(200).optional(),
    clientStepId: z.string().min(1).max(128).optional(),
    phase: z.enum(STEP_FRAME_PHASES).optional(),
    durationMs: z.number().int().min(0).optional(),
  })
  .refine(
    (frame) => (frame.phase === undefined && frame.durationMs === undefined) || frame.clientStepId !== undefined,
    {
      message: "phase and durationMs require clientStepId",
      path: ["clientStepId"],
    }
  )
  .refine((frame) => frame.phase === undefined || (PHASED_STEP_TYPES as readonly string[]).includes(frame.stepType), {
    message: "Only tool steps may carry a phase",
    path: ["phase"],
  })

export const recordSealedInvocationStepSchema = z.object({
  stepId: z.string().min(1).max(128),
  stepType: z.enum(AGENT_STEP_TYPES),
  messageId: z.string().min(1).max(128).optional(),
  ciphertext: z.base64().min(1),
  envelope: sealedStreamEnvelopeSchema,
  durationMs: z.number().int().min(0).optional(),
})

export const startSealedInvocationStepSchema = z.object({
  stepId: z.string().min(1).max(128),
  stepType: z.enum(AGENT_STEP_TYPES),
  messageId: z.string().min(1).max(128).optional(),
  ciphertext: z.base64().min(1).optional(),
  envelope: sealedStreamEnvelopeSchema.optional(),
})

const sealedAttachmentIdsSchema = z.array(z.string().min(1).max(128)).max(16).optional()

export const sendSealedInvocationMessageSchema = z.object({
  messageId: z.string().min(1).max(128),
  ciphertext: z.base64().min(1),
  envelope: sealedStreamEnvelopeSchema,
  attachmentIds: sealedAttachmentIdsSchema,
})

export const completeSealedInvocationSchema = z
  .object({
    sourceRevision: z.number().int().min(0).optional(),
    reply: z
      .object({
        messageId: z.string().min(1).max(128),
        ciphertext: z.base64().min(1),
        envelope: sealedStreamEnvelopeSchema,
        attachmentIds: sealedAttachmentIdsSchema,
      })
      .optional(),
    noResponse: z.boolean().optional(),
  })
  .refine((value) => value.noResponse === true || value.reply != null, {
    message: "Either reply or noResponse is required",
    path: ["reply"],
  })

export const listMessagesSchema = z
  .object({
    before: z.string().regex(/^\d+$/, "must be a numeric sequence").optional(),
    after: z.string().regex(/^\d+$/, "must be a numeric sequence").optional(),
    limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  })
  .refine((data) => !(data.before && data.after), {
    message: "Provide at most one of 'before' or 'after'",
  })

export const publicConversationDirectiveSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("new") }),
  z.object({ intent: z.literal("existing"), conversationId: z.string().min(1).max(64) }),
])

export const sendMessageSchema = z
  .object({
    content: z.string().min(1, "content is required").optional(),
    sealed: sealedBodySchema.optional(),
    clientMessageId: z.string().max(128).optional(),
    metadata: messageMetadataSchema.optional(),
    conversation: publicConversationDirectiveSchema.optional(),
  })
  .refine((body) => (body.content == null) !== (body.sealed == null), {
    message: "Send either content or sealed, not both",
    path: ["content"],
  })
  .refine((body) => body.sealed == null || body.conversation == null, {
    message: "conversation is not supported for sealed messages",
    path: ["conversation"],
  })

export const updateMessageSchema = z.object({
  content: z.string().min(1, "content is required"),
})

export const messageReactionParamsSchema = z.object({
  messageId: z.string().min(1),
  emoji: z.string().min(1).max(100),
})

export const updateStreamSchema = z.object({
  description: z.string().max(STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH),
})

export const createStreamSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("channel"),
    slug: z.string().regex(SLUG_PATTERN, {
      message: "Slug must start with a letter and contain only lowercase letters, numbers, hyphens, or underscores",
    }),
    visibility: visibilitySchema.optional(),
    description: z.string().max(STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH).optional(),
    memberIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  }),
  z.object({
    type: z.literal("dm"),
    userId: z.string().min(1).max(64),
  }),
])

export const addStreamMemberSchema = z.object({
  userId: z.string().min(1).max(64),
})

export const findMessagesByMetadataSchema = z.object({
  metadata: messageMetadataFilterSchema,
  streamId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
})

export const listConversationsSchema = z.object({
  streamId: z.string().optional(),
  status: z.enum(CONVERSATION_STATUSES).optional(),
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
  includeArchived: z.enum(["true", "false"]).optional(),
})

export const getStreamConversationMapSchema = z.object({
  tz: z
    .string()
    .refine((tz) => isValidIanaTimezone(tz) && !/^[+-]/.test(tz))
    .describe(
      "Required IANA timezone (e.g. `Europe/Stockholm`) whose local midnights divide the days in `days`. " +
        "A missing or unknown zone, or a UTC offset such as `+05:30`, is a 400 `INVALID_TIMEZONE`."
    ),
})

export const listConversationMessagesSchema = z.object({
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
})

export const listMembersSchema = z.object({
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
})

export const listUsersSchema = z.object({
  query: z.string().optional(),
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
})

export const listEmojisSchema = z.object({
  type: z
    .enum(["all", ...EMOJI_TYPES])
    .optional()
    .default("all"),
  query: z.string().trim().min(1).optional(),
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
})

export const listMyMostUsedEmojisSchema = listEmojisSchema.omit({ after: true }).strict()

export const listMyBotsSchema = z.object({
  traits: z.enum(BOT_TRAITS).optional(),
})

export const listDelegationsQuerySchema = z.object({
  status: z.literal("open").optional().default("open"),
  since: z.string().datetime().optional(),
})

export const claimDelegationSchema = z.object({
  claimedByLabel: z.string().min(1).max(200),
  idempotencyKey: z.string().min(8).max(128).optional(),
})

export const reportDelegationStatusSchema = z.object({
  statusNote: z.string().min(1).max(2000).optional(),
})

export const completeDelegationSchema = z.object({
  resultMarkdown: z.string().min(1).max(50000).optional(),
  metadata: messageMetadataSchema.optional(),
})

export const failDelegationSchema = z.object({
  errorMessage: z.string().min(1).max(2000),
})

export const requestDelegationAccessSchema = z.object({
  requestedByLabel: z.string().max(200).optional(),
})

const decisionOptionSchema = z.object({
  id: z.string().min(1).max(DECISION_OPTION_ID_MAX_CHARS),
  label: z.string().min(1).max(DECISION_OPTION_LABEL_MAX_CHARS).optional(),
  tone: z.enum(DECISION_OPTION_TONES).default("neutral"),
})

export const createDecisionSchema = z
  .object({
    decisionId: z
      .string()
      .regex(/^dreq_[0-9A-HJKMNP-TV-Z]{26}$/, "decisionId must be a dreq_ id")
      .optional(),
    title: z.string().min(1).max(DECISION_TITLE_MAX_CHARS).optional(),
    bodyMarkdown: z.string().max(DECISION_BODY_MAX_CHARS).optional(),
    sealed: sealedBodySchema.optional(),
    options: z
      .array(decisionOptionSchema)
      .min(1)
      .max(DECISION_OPTIONS_MAX)
      .refine((options) => new Set(options.map((option) => option.id)).size === options.length, {
        message: "Option ids must be unique",
      }),
    allowNote: z.boolean().default(false),
    externalRef: z.string().max(DECISION_EXTERNAL_REF_MAX_CHARS).optional(),
    expiresInMs: z.number().int().min(1000).max(DECISION_MAX_EXPIRES_IN_MS).optional(),
    runtimeSessionId: z.string().min(1).optional(),
    invocationId: z.string().min(1).optional(),
  })
  .refine((body) => (body.title == null) !== (body.sealed == null), {
    message: "Send either title or sealed, not both",
    path: ["title"],
  })
  .refine((body) => body.options.every((option) => (option.label == null) === (body.sealed != null)), {
    message: "Label every option, or none when the card is sealed",
    path: ["options"],
  })
  .refine((body) => body.sealed == null || body.decisionId != null, {
    message: "A sealed decision carries the decisionId its ciphertext is bound to",
    path: ["decisionId"],
  })

const docHostStreamId = z.string().min(1).max(64)
const docReason = z.string().trim().min(1).max(DOC_REASON_MAX_CHARS)
const docMarkdown = z.string().max(DOC_PUBLIC_MARKDOWN_MAX_CHARS)

export const listDocsQuerySchema = z.object({
  streamId: docHostStreamId.optional(),
  query: z.string().trim().min(1).max(200).optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
})

export const listAuditEventsSchema = z.object({
  actorId: z.string().min(1).optional(),
  onBehalfOfUserId: z.string().min(1).optional(),
  operation: z.string().min(1).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  after: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
})

export const createDocSchema = z
  .object({
    streamId: docHostStreamId.optional(),
    visibility: visibilitySchema.optional(),
    title: z.string().trim().min(1).max(100).optional(),
    markdown: docMarkdown.min(1).optional(),
    reason: docReason.optional(),
  })
  .refine((body) => body.markdown === undefined || body.reason !== undefined, {
    message: "reason is required when markdown is sent",
    path: ["reason"],
  })

export const docSectionParamSchema = docIdParamSchema.extend({
  blockId: z.string().startsWith("blk_").max(64),
})

export const commentOnDocSectionSchema = z.object({
  content: z.string().min(1, "content is required"),
  clientMessageId: z.string().max(128).optional(),
  metadata: messageMetadataSchema.optional(),
})

export const moveDocSchema = z.object({
  toStreamId: docHostStreamId.nullable(),
  fromStreamId: docHostStreamId.nullable().optional(),
  visibility: visibilitySchema.optional(),
})

export const editDocSchema = z.object({
  reason: docReason,
  edits: z
    .array(
      z.object({
        blockId: z.string().min(1).max(64).optional(),
        old: docMarkdown.min(1),
        new: docMarkdown,
      })
    )
    .min(1)
    .max(100),
})
