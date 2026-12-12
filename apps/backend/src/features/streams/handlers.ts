import { z } from "zod"
import type { Request, Response } from "express"
import type { StreamService } from "./service"
import type { StreamReadService } from "./read-service"
import type { EventService } from "../messaging"
import { collectThreadAnchorIds, enrichEventsWithLinkPreviews, hydrateSlotsForEvents } from "./bootstrap-enrichment"
import { StreamPreviewHistoryService, previewHistorySchema } from "./preview-history-service"
import type { ActivityService } from "../activity"
import type { LinkPreviewService } from "../link-previews"
import { serializeBotRuntimePresence, type BotRuntimeService } from "../bot-runtimes"
import type { CommandAvailabilityService } from "../commands"
import type { WorkspaceIntegrationService } from "../workspace-integrations"
import type { StreamConnectionService } from "../stream-connections"
import { setAuditSubjects, type AuditSubjectRef } from "../access-log"
import { EVENTS_DEFAULT_LIMIT } from "./event-repository"
import type { EventType, StreamType, E2eKeyWrapsResponse, ToolPrivacyPolicy, ToolPrivacyCategory } from "@threahq/types"
import {
  ARIADNE_PERSONA_SLUG,
  ContextIntents,
  ContextRefKinds,
  StreamTypes,
  SLUG_PATTERN,
  CompanionModes,
  E2E_ACTOR_KINDS,
  E2E_KEY_WRAP_RECIPIENT_KINDS,
  TOOL_PRIVACY_CATEGORIES,
  threaDocumentSchema,
  STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH,
  STREAM_DISPLAY_NAME_MAX_LENGTH,
  streamCapabilities,
  isTopLevelDoc,
  STREAM_TYPES,
} from "@threahq/types"
import { ARCHIVE_STATUSES, type ArchiveStatus } from "@threahq/record"
import type { Pool } from "pg"
import {
  PersonaRepository,
  assertAssignablePersona,
  assertRefAccess,
  fetchStreamBag,
  contextBagSchema,
  resolveDefaultPersona,
} from "../agents"
import { UserE2eKeysRepository } from "../user-e2e-keys"
import { HttpError } from "../../lib/errors"
import { validateRequest } from "@threahq/backend-common"
import { sendBootstrapJson } from "../../lib/observability"
import {
  agentModelSchema,
  streamTypeSchema,
  visibilitySchema,
  companionModeSchema,
  memoryModeSchema,
  notificationLevelSchema,
} from "../../lib/schemas"

const DRAFT_ID_PATTERN = /^draft_[A-Za-z0-9]{1,64}$/

const DOC_UNSUPPORTED_CREATE_FIELDS = [
  "slug",
  "description",
  "companionMode",
  "companionPersonaId",
  "memberIds",
  "e2eOwnerKeyId",
] as const

function isStreamType(value: string): value is StreamType {
  return (STREAM_TYPES as readonly string[]).includes(value)
}

function isArchiveStatus(value: string): value is ArchiveStatus {
  return (ARCHIVE_STATUSES as readonly string[]).includes(value)
}

const repeatableQueryValue = z
  .union([z.string(), z.array(z.string())])
  .optional()
  .transform((value) => (value ? [value].flat() : undefined))

export const streamListQuerySchema = z.object({
  stream_type: repeatableQueryValue.transform((values) => values?.filter(isStreamType)),
  status: repeatableQueryValue.transform((values) => values?.filter(isArchiveStatus)),
})

const createStreamSchema = z
  .object({
    type: streamTypeSchema.extract(["scratchpad", "channel", "thread", "aside", "doc"]),
    slug: z
      .string()
      .regex(SLUG_PATTERN, {
        message: "Slug must start with a letter and contain only lowercase letters, numbers, hyphens, or underscores",
      })
      .optional(),
    displayName: z.string().min(1).max(STREAM_DISPLAY_NAME_MAX_LENGTH).optional(),
    description: z.string().optional(),
    visibility: visibilitySchema.optional(),
    companionMode: companionModeSchema.optional(),
    companionPersonaId: z.string().optional(),
    parentStreamId: z.string().optional(),
    parentAnchorId: z.string().optional(),
    conversationId: z.string().optional(),
    memberIds: z.array(z.string().min(1)).max(50).optional(),
    contextBag: z.lazy(() => contextBagSchema).optional(),
    e2eEnabled: z.literal(true).optional(),
    e2eOwnerKeyId: z.string().min(1).optional(),
    allowedToolCategories: z.array(z.enum(TOOL_PRIVACY_CATEGORIES)).nullable().optional(),
    draftId: z.string().regex(DRAFT_ID_PATTERN).optional(),
    agentBotId: z.string().min(1).optional(),
    agentModel: agentModelSchema.optional(),
  })
  .refine((data) => data.agentModel === undefined || data.agentBotId !== undefined, {
    message: "agentModel needs agentBotId",
    path: ["agentModel"],
  })
  .refine((data) => data.draftId === undefined || data.type === "scratchpad", {
    message: "draftId is only supported on scratchpad creation",
    path: ["draftId"],
  })
  .refine((data) => data.agentBotId === undefined || data.type === "scratchpad", {
    message: "agentBotId is only supported on scratchpad creation",
    path: ["agentBotId"],
  })
  .refine((data) => data.agentBotId === undefined || (data.companionMode !== CompanionModes.ON && !data.contextBag), {
    message: "A bot agent and the companion are mutually exclusive",
    path: ["agentBotId"],
  })
  .refine((data) => data.type !== "channel" || data.slug, {
    message: "Slug is required for channels",
    path: ["slug"],
  })
  .refine((data) => data.type !== "thread" || !!data.parentStreamId, {
    message: "parentStreamId is required for threads",
    path: ["parentStreamId"],
  })
  .refine((data) => data.type !== "thread" || !!data.parentAnchorId, {
    message: "parentAnchorId is required for threads",
    path: ["parentAnchorId"],
  })
  .refine((data) => data.type !== "aside" || !!data.parentStreamId, {
    message: "parentStreamId is required for asides",
    path: ["parentStreamId"],
  })
  .refine((data) => data.type !== "doc" || data.parentAnchorId === undefined, {
    message: "A doc has no anchor",
    path: ["parentAnchorId"],
  })
  .refine((data) => data.type !== "doc" || DOC_UNSUPPORTED_CREATE_FIELDS.every((field) => data[field] === undefined), {
    message: `Docs do not support ${DOC_UNSUPPORTED_CREATE_FIELDS.join(", ")} on creation`,
    path: ["type"],
  })
  .refine((data) => data.conversationId === undefined || data.type === "aside", {
    message: "conversationId is only supported on aside creation",
    path: ["conversationId"],
  })
  .refine((data) => !data.contextBag || data.type === "scratchpad" || data.type === "aside", {
    message: "contextBag is only supported on scratchpad or aside creation",
    path: ["contextBag"],
  })
  .refine((data) => !data.contextBag || (data.type === "aside") === (data.contextBag.intent === ContextIntents.ASIDE), {
    message: "the aside intent is required on aside creation and only there",
    path: ["contextBag", "intent"],
  })
  .refine(
    (data) =>
      !data.contextBag ||
      data.contextBag.refs.every(
        (ref) => ref.kind !== ContextRefKinds.VIEWPORT || ref.streamId === data.parentStreamId
      ),
    {
      message: "a viewport ref must snapshot the aside's host stream",
      path: ["contextBag", "refs"],
    }
  )
  .refine((data) => !data.e2eEnabled || data.type === "scratchpad", {
    message: "E2E encryption is only supported on scratchpad creation",
    path: ["e2eEnabled"],
  })
  .refine((data) => !data.e2eEnabled || !!data.e2eOwnerKeyId, {
    message: "e2eOwnerKeyId is required when e2eEnabled is true",
    path: ["e2eOwnerKeyId"],
  })
  .refine((data) => !data.e2eEnabled || !data.contextBag, {
    message: "contextBag and E2E are mutually exclusive in Phase 1",
    path: ["e2eEnabled"],
  })
  .refine((data) => data.allowedToolCategories === undefined || data.type === "scratchpad" || data.type === "aside", {
    message: "allowedToolCategories is only supported on scratchpad or aside creation",
    path: ["allowedToolCategories"],
  })

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

const sealedNameEnvelopeSchema = z.object({
  v: z.number(),
  keyGeneration: z.number().int().min(0),
  iv: z.string().min(1),
  aad: z.string().min(1),
})

const updateStreamSchema = z
  .object({
    displayName: z.string().min(1).max(STREAM_DISPLAY_NAME_MAX_LENGTH).optional(),
    slug: z
      .string()
      .regex(SLUG_PATTERN, {
        message: "Slug must start with a letter and contain only lowercase letters, numbers, hyphens, or underscores",
      })
      .optional(),
    description: z.string().max(STREAM_DESCRIPTION_MAX_MARKDOWN_LENGTH).optional(),
    descriptionJson: threaDocumentSchema.optional(),
    visibility: visibilitySchema.optional(),
    memoryMode: memoryModeSchema.optional(),
    sealedNameCiphertext: z.string().min(1).regex(BASE64_PATTERN, "must be base64").nullable().optional(),
    sealedNameEnvelope: sealedNameEnvelopeSchema.nullable().optional(),
  })
  .refine(
    (v) => {
      const c = v.sealedNameCiphertext
      const e = v.sealedNameEnvelope
      if (c === undefined && e === undefined) return true
      if (c === null && e === null) return true
      return typeof c === "string" && e != null
    },
    {
      message: "sealedNameCiphertext and sealedNameEnvelope must be set together, cleared together, or omitted",
      path: ["sealedNameCiphertext"],
    }
  )

const regenerateTitleParamsSchema = z.object({ workspaceId: z.string().min(1), streamId: z.string().min(1) }).strict()

const regenerateTitleSchema = z
  .object({
    sealedNameCiphertext: z.string().min(1).regex(BASE64_PATTERN, "must be base64").optional(),
    sealedNameEnvelope: sealedNameEnvelopeSchema.optional(),
  })
  .strict()
  .refine((value) => (value.sealedNameCiphertext === undefined) === (value.sealedNameEnvelope === undefined), {
    message: "sealedNameCiphertext and sealedNameEnvelope must be supplied together",
    path: ["sealedNameCiphertext"],
  })

const updateCompanionModeSchema = z.object({
  companionMode: companionModeSchema,
  companionPersonaId: z.string().nullable().optional(),
})

const setAgentSchema = z
  .object({
    botId: z.string().min(1).nullable(),
    model: agentModelSchema.nullable().optional(),
  })
  .refine((data) => data.model == null || data.botId !== null, {
    message: "model needs botId",
    path: ["model"],
  })

const updateToolPolicySchema = z.object({
  allowedCategories: z.array(z.enum(TOOL_PRIVACY_CATEGORIES)).nullable(),
})

const setNotificationLevelSchema = z.object({
  notificationLevel: notificationLevelSchema.nullable(),
})

const markAsReadSchema = z.union([
  z.object({ lastEventId: z.string() }).strict(),
  z.object({ lastMessageId: z.string() }).strict(),
])

const markUnreadSchema = z.object({
  messageId: z.string(),
})

const checkSlugAvailableSchema = z.object({
  slug: z.string().min(1, "slug query parameter is required"),
  exclude: z.string().optional(),
})

const addMemberSchema = z.object({
  memberId: z.string().min(1, "memberId is required"),
})

const inviteActorSchema = z
  .object({
    kind: z.enum(E2E_ACTOR_KINDS),
    actorId: z.string().min(1).max(128).optional(),
  })
  .refine((d) => d.kind !== "bot" || !!d.actorId, {
    message: "actorId is required when inviting a bot",
    path: ["actorId"],
  })

const revokeActorParamsSchema = z.object({
  kind: z.enum(E2E_ACTOR_KINDS),
  actorId: z.string().min(1).max(128),
})

const storeKeyWrapSchema = z.object({
  wrapEnc: z.string().min(1).max(1024),
  wrapCt: z.string().min(1).max(1024),
})

const rollKeySchema = z.object({
  keyGeneration: z.number().int().min(1),
  wraps: z
    .array(
      z.object({
        recipientKeyId: z.string().min(1).max(128),
        recipientKind: z.enum(E2E_KEY_WRAP_RECIPIENT_KINDS),
        wrapEnc: z.string().min(1).max(1024),
        wrapCt: z.string().min(1).max(1024),
      })
    )
    .min(1)
    .max(64),
})

const actorRewrapSchema = z.object({
  keyGeneration: z.number().int().min(0),
  wraps: z
    .array(
      z.object({
        keyGeneration: z.number().int().min(0).optional(),
        recipientKeyId: z.string().min(1).max(128),
        recipientKind: z.enum(E2E_KEY_WRAP_RECIPIENT_KINDS),
        wrapEnc: z.string().min(1).max(1024),
        wrapCt: z.string().min(1).max(1024),
      })
    )
    .min(1)
    .max(64),
})

function streamSequenceRangeRef(streamId: string, events: readonly { sequence: string | bigint }[]): AuditSubjectRef {
  const ref: AuditSubjectRef = { type: "stream", id: streamId }
  if (events.length === 0) return ref
  let min = BigInt(events[0].sequence)
  let max = min
  for (const event of events) {
    const sequence = BigInt(event.sequence)
    if (sequence < min) min = sequence
    if (sequence > max) max = sequence
  }
  ref.fromSeq = Number(min)
  ref.toSeq = Number(max)
  return ref
}

const numericString = z.string().regex(/^\d+$/, "must be a numeric string")

const listEventsQuerySchema = z
  .object({
    type: z.union([z.string(), z.array(z.string())]).optional(),
    limit: z.coerce.number().int().positive().max(200).optional(),
    after: numericString.optional(),
    before: numericString.optional(),
  })
  .refine((d) => !(d.after && d.before), {
    message: "after and before are mutually exclusive",
    path: ["after"],
  })

const listEventsAroundQuerySchema = z
  .object({
    eventId: z.string().optional(),
    messageId: z.string().optional(),
    date: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(2).max(100).optional(),
  })
  .refine((d) => [d.eventId, d.messageId, d.date].filter(Boolean).length === 1, {
    message: "exactly one of eventId, messageId, or date is required",
    path: ["eventId"],
  })

const streamBootstrapQuerySchema = z.object({
  after: numericString.optional(),
})

const disallowedUpdateFields: Record<StreamType, Record<string, string> | null> = {
  [StreamTypes.CHANNEL]: { displayName: "Channels cannot set displayName — use slug" },
  [StreamTypes.SCRATCHPAD]: { slug: "Scratchpads do not have slugs", visibility: "Scratchpads are always private" },
  [StreamTypes.THREAD]: {
    slug: "Threads inherit slug and visibility from parent",
    visibility: "Threads inherit slug and visibility from parent",
    memoryMode: "Threads inherit memory settings from their parent",
  },
  [StreamTypes.DM]: {
    displayName: "Direct messages have no editable name",
    slug: "Direct messages have no slug",
    visibility: "Direct messages are always private",
  },
  [StreamTypes.SYSTEM]: null,
  [StreamTypes.ASIDE]: {
    slug: "Asides do not have slugs",
    visibility: "Asides are always private",
    memoryMode: "Asides never extract memory",
  },
  [StreamTypes.DOC]: {
    slug: "Docs do not have slugs",
    visibility: "Docs under another stream inherit its visibility",
    memoryMode: "Docs under another stream inherit its memory settings",
  },
}

const disallowedTopLevelDocUpdateFields = { slug: disallowedUpdateFields[StreamTypes.DOC]!.slug }

function updateSchemaFor(stream: { type: StreamType; parentStreamId: string | null }) {
  const disallowed = isTopLevelDoc(stream) ? disallowedTopLevelDocUpdateFields : disallowedUpdateFields[stream.type]
  if (disallowed === null) return null

  return updateStreamSchema.superRefine((data, ctx) => {
    for (const [field, message] of Object.entries(disallowed)) {
      if (data[field as keyof typeof data] !== undefined) {
        ctx.addIssue({ code: "custom", path: [field], message })
      }
    }
  })
}

export {
  createStreamSchema,
  updateStreamSchema,
  updateCompanionModeSchema,
  setNotificationLevelSchema,
  markAsReadSchema,
}

interface Dependencies {
  pool: Pool
  streamService: StreamService
  streamReadService: StreamReadService
  eventService: EventService
  activityService?: ActivityService
  linkPreviewService: LinkPreviewService
  botRuntimeService: BotRuntimeService
  commandAvailabilityService: CommandAvailabilityService
  workspaceIntegrationService: WorkspaceIntegrationService
  streamConnectionService: StreamConnectionService
  callService?: import("../calls").CallService
}

export function createStreamHandlers({
  pool,
  streamService,
  streamReadService,
  eventService,
  activityService,
  linkPreviewService,
  botRuntimeService,
  commandAvailabilityService,
  workspaceIntegrationService,
  streamConnectionService,
  callService,
}: Dependencies) {
  const previewHistoryService = new StreamPreviewHistoryService({ pool, eventService, linkPreviewService })
  return {
    async previewHistory(req: Request, res: Response) {
      const { streamIds } = validateRequest(previewHistorySchema, req.body)
      const result = await previewHistoryService.get(req.workspaceId!, req.user!.id, streamIds)
      setAuditSubjects(
        res,
        result.results.flatMap((entry) =>
          entry.status === 200 ? [streamSequenceRangeRef(entry.streamId, entry.history.events)] : []
        ),
        result.results.flatMap((entry) =>
          entry.status === 200 ? [] : [{ status: entry.status, subject: { type: "stream", id: entry.streamId } }]
        )
      )
      res.json(result)
    },

    async list(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { stream_type: types, status: archiveStatus } = validateRequest(streamListQuerySchema, req.query)

      const onlyUnknownTypesRequested = types?.length === 0
      if (onlyUnknownTypesRequested) {
        res.json({ streams: [] })
        return
      }

      const streams = await streamService.list(workspaceId, userId, { types, archiveStatus })
      res.json({ streams: await streamService.withAgents(workspaceId, streams) })
    },

    async create(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(createStreamSchema, req.body)

      const {
        type,
        slug,
        displayName,
        description,
        visibility,
        companionMode,
        companionPersonaId,
        parentStreamId,
        parentAnchorId,
        conversationId,
        memberIds,
        contextBag,
        e2eEnabled,
        e2eOwnerKeyId,
        allowedToolCategories,
        draftId,
        agentBotId,
        agentModel,
      } = data

      let resolvedE2eOwnerKeyId: string | undefined
      if (e2eEnabled) {
        const key = await UserE2eKeysRepository.getByKeyId(pool, workspaceId, e2eOwnerKeyId!)
        if (!key || key.userId !== userId || key.revokedAt !== null) {
          throw new HttpError("E2E key not found, revoked, or not owned by caller", {
            status: 400,
            code: "E2E_KEY_INVALID",
          })
        }
        resolvedE2eOwnerKeyId = key.keyId
      }

      let resolvedCompanionMode = companionMode
      let resolvedPersonaId = companionPersonaId
      if (e2eEnabled) {
        resolvedCompanionMode = companionMode ?? CompanionModes.ON
        resolvedPersonaId = undefined
      }
      if (contextBag) {
        for (const ref of contextBag.refs) {
          await assertRefAccess(pool, ref, userId, workspaceId)
        }
      }
      if (contextBag || type === StreamTypes.ASIDE) {
        // oxlint-disable-next-line threa/mention-identity-by-id -- the built-in persona's fixed slug, not a mention
        const ariadne = await PersonaRepository.findBySlug(pool, ARIADNE_PERSONA_SLUG, workspaceId)
        if (!ariadne) {
          return res.status(503).json({
            error: {
              code: "ARIADNE_PERSONA_MISSING",
              message: "Ariadne persona not yet provisioned in this workspace",
            },
          })
        }
        resolvedCompanionMode = CompanionModes.ON
        resolvedPersonaId = ariadne.id
      }
      if (companionPersonaId != null && !e2eEnabled && !contextBag && type !== StreamTypes.ASIDE) {
        await assertAssignablePersona(pool, companionPersonaId, workspaceId, { callerUserId: userId })
      }
      if (type === StreamTypes.SCRATCHPAD && !e2eEnabled && !resolvedPersonaId) {
        const defaultPersona = await resolveDefaultPersona(pool, workspaceId, userId)
        resolvedPersonaId = defaultPersona?.id
      }

      if (agentBotId) {
        const stream = await botRuntimeService.createAgentScratchpad({
          workspaceId,
          displayName,
          description,
          companionPersonaId: resolvedPersonaId,
          createdBy: userId,
          e2e: resolvedE2eOwnerKeyId ? { ownerKeyId: resolvedE2eOwnerKeyId } : undefined,
          allowedToolCategories,
          draftId,
          agentBotId,
          agentModel: agentModel ?? null,
        })
        return res.status(201).json({ stream: await streamService.withAgent(workspaceId, stream) })
      }

      const stream = await streamService.create({
        workspaceId,
        type,
        slug,
        displayName,
        description,
        visibility,
        companionMode: resolvedCompanionMode,
        companionPersonaId: resolvedPersonaId,
        parentStreamId,
        parentAnchorId,
        conversationId,
        memberIds,
        createdBy: userId,
        contextBag,
        e2e: resolvedE2eOwnerKeyId ? { ownerKeyId: resolvedE2eOwnerKeyId } : undefined,
        allowedToolCategories,
        draftId,
      })

      res.status(201).json({ stream: await streamService.withAgent(workspaceId, stream) })
    },

    async get(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const stream = await streamService.validateStreamAccess(streamId, workspaceId, userId)
      res.json({ stream: await streamService.withAgent(workspaceId, stream) })
    },

    async update(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const stream = await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const schema = updateSchemaFor(stream)
      if (!schema) {
        await streamService.assertWritable(streamId, workspaceId, { kind: "user", userId })
        throw new HttpError("Cannot update this stream type", { status: 403, code: "STREAM_IMMUTABLE" })
      }

      const data = validateRequest(schema, req.body)

      const {
        displayName,
        slug,
        description,
        descriptionJson,
        visibility,
        memoryMode,
        sealedNameCiphertext,
        sealedNameEnvelope,
      } = data

      let sealedName: { ciphertext: string; envelope: unknown } | null | undefined
      if (sealedNameCiphertext != null && sealedNameEnvelope != null) {
        sealedName = { ciphertext: sealedNameCiphertext, envelope: sealedNameEnvelope }
      } else if (sealedNameCiphertext === null || sealedNameEnvelope === null) {
        sealedName = null
      }

      const updated = await streamService.updateStream(
        streamId,
        {
          displayName,
          slug,
          description,
          descriptionJson,
          actorId: userId,
          visibility,
          memoryMode,
          sealedName,
        },
        {
          workspaceId,
          principal: { kind: "user", userId },
        }
      )
      res.json({ stream: updated })
    },

    async regenerateTitle(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = validateRequest(regenerateTitleParamsSchema, req.params)
      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      const body = validateRequest(regenerateTitleSchema, req.body ?? {})
      const sealedName =
        body.sealedNameCiphertext && body.sealedNameEnvelope
          ? { ciphertext: body.sealedNameCiphertext, envelope: body.sealedNameEnvelope }
          : undefined
      const result = await streamService.regenerateDisplayName(
        workspaceId,
        streamId,
        { kind: "user", userId },
        sealedName
      )
      res.json(result)
    },

    async listEvents(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const { type, limit, after, before } = validateRequest(listEventsQuerySchema, req.query)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const types = type ? ((Array.isArray(type) ? type : [type]) as EventType[]) : undefined

      const events = await eventService.refreshAttachmentState(
        workspaceId,
        await eventService.listEvents(workspaceId, streamId, {
          types,
          limit,
          afterSequence: after ? BigInt(after) : undefined,
          beforeSequence: before ? BigInt(before) : undefined,
          viewerId: userId,
        })
      )

      const eventsWithLinkPreviews = await enrichEventsWithLinkPreviews(linkPreviewService, workspaceId, userId, events)
      const { slots, sharedMessages } = await hydrateSlotsForEvents(pool, workspaceId, userId, eventsWithLinkPreviews)

      setAuditSubjects(res, [streamSequenceRangeRef(streamId, events)])

      res.json({ events: eventsWithLinkPreviews, slots, sharedMessages })
    },

    async listEventsAround(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const { eventId, messageId, date, limit } = validateRequest(listEventsAroundQuerySchema, req.query)

      const stream = await streamService.validateStreamAccess(streamId, workspaceId, userId)

      let result: Awaited<ReturnType<typeof eventService.listEventsAround>>
      let anchorMessageId: string | null | undefined
      if (date) {
        const dateResult = await eventService.listEventsAroundDate(workspaceId, streamId, new Date(date), {
          limit,
          viewerId: userId,
        })
        anchorMessageId = dateResult.anchorMessageId
        result = dateResult
      } else {
        const targetId = (eventId ?? messageId)!
        result = await eventService.listEventsAround(workspaceId, streamId, targetId, {
          idType: eventId ? "event" : "message",
          limit,
          viewerId: userId,
        })
      }

      const candidateAnchorIds = collectThreadAnchorIds(result.events)
      const { threadDataMap, threadSummaryMap } = await streamService.getViewerThreads(
        workspaceId,
        stream,
        userId,
        candidateAnchorIds
      )
      const enrichedEvents = await eventService.enrichBootstrapEvents(result.events, threadDataMap, threadSummaryMap, {
        workspaceId,
        streamId,
      })
      const eventsWithLinkPreviews = await enrichEventsWithLinkPreviews(
        linkPreviewService,
        workspaceId,
        userId,
        enrichedEvents
      )
      const { slots, sharedMessages } = await hydrateSlotsForEvents(pool, workspaceId, userId, eventsWithLinkPreviews)

      const aroundSubjects: AuditSubjectRef[] = [streamSequenceRangeRef(streamId, result.events)]
      const anchorId = anchorMessageId ?? messageId ?? eventId
      if (anchorId) aroundSubjects.push({ type: eventId ? "event" : "message", id: anchorId })
      setAuditSubjects(res, aroundSubjects)

      res.json({
        events: eventsWithLinkPreviews,
        slots,
        sharedMessages,
        hasOlder: result.hasOlder,
        hasNewer: result.hasNewer,
        ...(anchorMessageId !== undefined ? { anchorMessageId } : {}),
      })
    },

    async updateCompanionMode(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const { companionMode, companionPersonaId } = validateRequest(updateCompanionModeSchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const updated = await streamService.updateCompanionMode(
        streamId,
        workspaceId,
        companionMode,
        companionPersonaId,
        userId
      )

      res.json({ stream: await streamService.withAgent(workspaceId, updated) })
    },

    async setAgent(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const { botId, model } = validateRequest(setAgentSchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const stream = await botRuntimeService.setScratchpadAgent({
        workspaceId,
        rootStreamId: streamId,
        userId,
        botId,
        model: model ?? null,
      })

      res.json({ stream })
    },

    async updateToolPolicy(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const { allowedCategories } = validateRequest(updateToolPolicySchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const allowedToolCategories = await streamService.setStreamToolPolicy(workspaceId, streamId, allowedCategories, {
        kind: "user",
        userId,
      })
      res.json({ data: { allowedToolCategories } })
    },

    async setNotificationLevel(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const data = validateRequest(setNotificationLevelSchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const membership = await streamService.setNotificationLevel(workspaceId, streamId, userId, data.notificationLevel)
      if (!membership) {
        return res.status(404).json({ error: "Not a member of this stream" })
      }

      res.json({ membership })
    },

    async markAsRead(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const data = validateRequest(markAsReadSchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const { membership, readState, lastReadOrdinal, readMessageIds, inboxHeld } = await streamReadService.markAsRead(
        workspaceId,
        streamId,
        userId,
        "lastEventId" in data ? { eventId: data.lastEventId } : { messageId: data.lastMessageId }
      )

      res.json({ membership: membership ?? null, readState, lastReadOrdinal, readMessageIds, inboxHeld })
    },

    async markUnread(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const data = validateRequest(markUnreadSchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const { membership, readState } = await streamService.markUnread(workspaceId, streamId, userId, data.messageId)

      res.json({ membership, readState })
    },

    async archive(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      const archived = await streamService.archiveStream(streamId, workspaceId, userId)
      res.json({ stream: archived })
    },

    async unarchive(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      const unarchived = await streamService.unarchiveStream(streamId, workspaceId, userId)
      res.json({ stream: unarchived })
    },

    async join(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const membership = await streamService.joinPublicChannel(streamId, workspaceId, userId)
      res.json({ data: { membership } })
    },

    async bootstrap(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params
      const startedAt = Date.now()
      const query = validateRequest(streamBootstrapQuerySchema, req.query)
      const afterSequence = query.after ? BigInt(query.after) : undefined

      const stream = await streamService.validateStreamAccess(streamId, workspaceId, userId)
      const hostHidden =
        stream.type === StreamTypes.DOC && !(await streamService.readsDocWithoutGrant(stream, workspaceId, userId))

      const toolPolicyReads: Promise<[ToolPrivacyPolicy, ToolPrivacyCategory[] | undefined]> =
        stream.type === StreamTypes.SCRATCHPAD
          ? Promise.all([
              streamService.getStreamToolPolicy(workspaceId, stream),
              workspaceIntegrationService.getAvailableToolCategories(workspaceId),
            ])
          : Promise.resolve([null, undefined])

      const snapshotAt = new Date().toISOString()

      const [
        members,
        botMemberIds,
        membership,
        viewerReadState,
        latestSequence,
        activityCounts,
        archivedAncestor,
        connectedWorkspaces,
      ] = await Promise.all([
        hostHidden ? Promise.resolve([]) : streamService.getMembers(workspaceId, streamId),
        hostHidden ? Promise.resolve([]) : streamService.getBotMemberIds(workspaceId, streamId),
        streamService.getMembership(workspaceId, streamId, userId),
        streamService.getViewerReadState(workspaceId, streamId, userId),
        eventService.getLatestSequence(workspaceId, streamId),
        activityService?.getUnreadCountsForStream(userId, workspaceId, streamId),
        stream.parentStreamId && !hostHidden
          ? streamService.findArchivedAncestor(workspaceId, streamId)
          : Promise.resolve(null),
        hostHidden ? Promise.resolve([]) : streamConnectionService.listConnectedWorkspaces({ workspaceId, stream }),
      ])
      const botRuntimePresences = await botRuntimeService.findStreamBotPresences({
        workspaceId,
        botIds: botMemberIds,
        streamId: stream.id,
        sessionLinked: stream.type === StreamTypes.SCRATCHPAD,
      })
      const commands = await commandAvailabilityService.listStreamCommands({ workspaceId, userId, streamId })
      const botRuntimePresence = Object.fromEntries(
        botMemberIds.map((botId) => [botId, serializeBotRuntimePresence(botRuntimePresences.get(botId) ?? null)])
      )

      const { unreadCount, totalCount: messageCount } = await streamService.getEffectiveUnreadSummary(
        workspaceId,
        streamId,
        userId
      )
      const readStateSequence = viewerReadState?.lastReadEventId
        ? ((await streamService.getSequencesByEventIds(workspaceId, [viewerReadState.lastReadEventId])).get(
            viewerReadState.lastReadEventId
          ) ?? null)
        : null

      let events = await eventService.listEvents(workspaceId, streamId, {
        limit: afterSequence !== undefined ? EVENTS_DEFAULT_LIMIT + 1 : EVENTS_DEFAULT_LIMIT,
        afterSequence,
        viewerId: userId,
      })
      let syncMode: "append" | "replace" = afterSequence !== undefined ? "append" : "replace"
      let hasOlderEvents = false

      if (afterSequence !== undefined && events.length > EVENTS_DEFAULT_LIMIT) {
        syncMode = "replace"
        events = await eventService.listEvents(workspaceId, streamId, { limit: EVENTS_DEFAULT_LIMIT, viewerId: userId })
        hasOlderEvents = true
      } else if (afterSequence === undefined) {
        hasOlderEvents = events.length === EVENTS_DEFAULT_LIMIT
      }

      const candidateAnchorIds = collectThreadAnchorIds(events)
      const threadScope = syncMode === "append" ? undefined : candidateAnchorIds
      const { threadDataMap, threadSummaryMap } = await streamService.getViewerThreads(
        workspaceId,
        stream,
        userId,
        threadScope
      )
      const threadStates =
        syncMode === "append"
          ? [...threadDataMap.entries()].map(([anchorId, thread]) => ({
              anchorId,
              threadId: thread.threadId,
              replyCount: thread.replyCount,
              threadSummary: threadSummaryMap.get(anchorId) ?? null,
            }))
          : undefined

      const enrichedEvents = await eventService.enrichBootstrapEvents(events, threadDataMap, threadSummaryMap, {
        workspaceId,
        streamId,
      })
      const eventsWithLinkPreviews = await enrichEventsWithLinkPreviews(
        linkPreviewService,
        workspaceId,
        userId,
        enrichedEvents
      )
      const { slots, sharedMessages } = await hydrateSlotsForEvents(pool, workspaceId, userId, eventsWithLinkPreviews)

      const contextBag = await fetchStreamBag(pool, { workspaceId, streamId, userId }, { skipAccessCheck: true })

      const [allowedToolCategories, configuredToolCategories] = await toolPolicyReads

      const bootstrapRef: AuditSubjectRef = { type: "stream", id: streamId, toSeq: Number(latestSequence ?? 0n) }
      if (afterSequence !== undefined) bootstrapRef.fromSeq = Number(afterSequence)
      else if (events.length > 0) bootstrapRef.fromSeq = Number(events[0].sequence)
      setAuditSubjects(res, [bootstrapRef])

      const canCarryCall = stream.type === StreamTypes.CHANNEL || stream.type === StreamTypes.DM
      const activeCall =
        callService && canCarryCall ? await callService.getStreamActiveCall({ workspaceId, streamId, userId }) : null

      sendBootstrapJson(res, "stream", startedAt, {
        stream: await streamService.withAgent(workspaceId, stream),
        archivedAncestor: archivedAncestor
          ? { streamId: archivedAncestor.streamId, archivedAt: archivedAncestor.archivedAt.toISOString() }
          : null,
        events: eventsWithLinkPreviews,
        slots,
        sharedMessages,
        members,
        botMemberIds,
        connectedWorkspaces,
        botRuntimePresence,
        commands,
        membership,
        readState: viewerReadState
          ? {
              lastReadEventId: viewerReadState.lastReadEventId,
              lastReadSequence: readStateSequence,
              lastReadAt: viewerReadState.lastReadAt ? viewerReadState.lastReadAt.toISOString() : null,
            }
          : null,
        latestSequence: (latestSequence ?? 0n).toString(),
        snapshotAt,
        hasOlderEvents,
        syncMode,
        threadStates,
        unreadCount,
        messageCount,
        mentionCount: activityCounts?.mentionCount ?? 0,
        activityCount: activityCounts?.totalCount ?? 0,
        contextBag,
        allowedToolCategories,
        configuredToolCategories,
        activeCall,
      })
    },

    async directoryStats(req: Request, res: Response) {
      const stats = await streamService.listDirectoryStats(req.workspaceId!, req.user!.id)
      res.json({ stats })
    },

    async checkSlugAvailable(req: Request, res: Response) {
      const workspaceId = req.workspaceId!

      const query = validateRequest(checkSlugAvailableSchema, req.query)

      const available = await streamService.checkSlugAvailable(workspaceId, query.slug, query.exclude)
      res.json({ available })
    },

    async addMember(req: Request, res: Response) {
      const actorId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const data = validateRequest(addMemberSchema, req.body)

      const stream = await streamService.validateStreamAccess(streamId, workspaceId, actorId)

      if (!streamCapabilities(stream).addMembers) {
        throw new HttpError("Cannot add members to this stream type", { status: 400, code: "ADD_MEMBER_NOT_ALLOWED" })
      }

      const membership = await streamService.addMember(streamId, data.memberId, workspaceId, actorId)
      res.status(201).json({ membership })
    },

    async removeMember(req: Request, res: Response) {
      const actor = req.user!
      const workspaceId = req.workspaceId!
      const { streamId, memberId } = req.params

      await streamService.validateStreamAccess(streamId, workspaceId, actor.id)
      await streamService.removeMember(streamId, memberId, req.workspaceId!, req.user!.id)
      res.status(204).send()
    },

    async inviteActor(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params
      const { kind, actorId } = inviteActorSchema.parse(req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const { stream, keyRoll } = await streamService.inviteActor(workspaceId, streamId, userId, kind, actorId)
      res.json({ stream, keyRoll })
    },

    async revokeActor(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params
      const { kind, actorId } = revokeActorParamsSchema.parse(req.params)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const { stream, keyRoll } = await streamService.revokeActor(workspaceId, streamId, userId, kind, actorId)
      res.json({ stream, keyRoll })
    },

    async rollE2eKey(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params
      const input = rollKeySchema.parse(req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      await streamService.rollStreamKey(workspaceId, streamId, userId, input)
      res.status(204).send()
    },

    async getE2eKeyWraps(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const { currentKeyGeneration, wraps, ownerUserId, liveActorRecipients } = await streamService.listE2eKeyWraps(
        workspaceId,
        streamId
      )
      const body: E2eKeyWrapsResponse = { currentKeyGeneration, wraps, ownerUserId, liveActorRecipients }
      res.json(body)
    },

    async reviveE2eActorKeyWraps(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params
      const input = actorRewrapSchema.parse(req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      await streamService.reviveActorKeyWraps(workspaceId, streamId, userId, input)
      res.status(204).send()
    },

    async storeE2eKeyWrap(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params
      const wrap = storeKeyWrapSchema.parse(req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      await streamService.storeOwnerKeyWrap(workspaceId, streamId, userId, wrap)
      res.status(204).send()
    },
  }
}
