import { z } from "zod"
import type { Request, Response } from "express"
import type { Pool, PoolClient } from "pg"
import type { EventService } from "./event-service"
import { StreamEventRepository, type Stream, type StreamService } from "../streams"
import type { Message } from "./repository"
import { copyWriteUnsupported, type StreamConnectionForwardService } from "../stream-connections"
import {
  type ConversationDirective,
  E2E_PLACEHOLDER_CONTENT_MARKDOWN,
  REFERENCE_AUDIENCE_MAX_STREAM_IDS,
  StreamConnectionErrorCodes,
} from "@threahq/types"
import { serializeBigInt, HttpError, validateRequest } from "@threahq/backend-common"
import { MessageNotFoundError } from "../../lib/errors"
import { requireWorkspaceShortcode, requireRemovableShortcode, normalizeMessage, toEmoji } from "../emoji"
import { collectAttachmentReferenceIds, parseMarkdown } from "@threahq/prosemirror"
import { deriveContentMarkdown } from "./content"
import { contentJsonSchema } from "./content-json-schema"
import type {
  JSONContent,
  ReferenceAudienceInput,
  ReferenceAudienceResponse,
  UnsharedReferencesResponse,
} from "@threahq/types"
import { messageMetadataSchema } from "./metadata-schema"
import { e2eEnvelopeSchema, MAX_E2E_CIPHERTEXT_BASE64_BYTES } from "./e2e-schema"
import type { EnqueuedMessageService } from "./enqueued-message-service"
import { ShareService } from "./sharing"

export const conversationDirectiveSchema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("new"), conversationId: z.string().startsWith("conv_").optional() }),
  z.object({ intent: z.literal("existing"), conversationId: z.string().min(1) }),
  z.object({ intent: z.literal("threadFromMessage"), sourceConversationId: z.string().min(1) }),
  z.object({ intent: z.literal("newSubtopic") }),
])

const _directiveSchemaToType = (d: z.infer<typeof conversationDirectiveSchema>): ConversationDirective => d
const _directiveTypeToSchema = (d: ConversationDirective): z.infer<typeof conversationDirectiveSchema> => d
void _directiveSchemaToType
void _directiveTypeToSchema

const commonMessageOptionsSchema = {
  attachmentIds: z.array(z.string()).optional(),
  clientMessageId: z.string().min(1).optional(),
  metadata: messageMetadataSchema.optional(),
  conversation: conversationDirectiveSchema.optional(),
  confirmedPrivacyWarning: z.boolean().optional(),
}

const createMessageJsonToStreamSchema = z.object({
  streamId: z.string().min(1, "streamId is required"),
  contentJson: contentJsonSchema,
  content: z.never().optional(),
  enqueue: z.literal(true).optional(),
  ...commonMessageOptionsSchema,
})

const createMessageMarkdownToStreamSchema = z.object({
  streamId: z.string().min(1, "streamId is required"),
  content: z.string().min(1, "content is required"),
  contentJson: z.never().optional(),
  enqueue: z.literal(true).optional(),
  ...commonMessageOptionsSchema,
})

const createMessageJsonToDmSchema = z.object({
  dmUserId: z.string().min(1, "dmUserId is required"),
  contentJson: contentJsonSchema,
  content: z.never().optional(),
  ...commonMessageOptionsSchema,
})

const createMessageMarkdownToDmSchema = z.object({
  dmUserId: z.string().min(1, "dmUserId is required"),
  content: z.string().min(1, "content is required"),
  contentJson: z.never().optional(),
  ...commonMessageOptionsSchema,
})

const createMessageE2eToStreamSchema = z.object({
  streamId: z.string().min(1, "streamId is required"),
  ciphertext: z.string().min(1, "ciphertext is required").max(MAX_E2E_CIPHERTEXT_BASE64_BYTES),
  envelope: e2eEnvelopeSchema,
  e2eVersion: z.number().int().positive(),
  attachmentIds: z.array(z.string()).optional(),
  clientMessageId: z.string().min(1).optional(),
  enqueue: z.literal(true).optional(),
})

const createPlaintextMessageSchema = z.union([
  createMessageJsonToStreamSchema,
  createMessageMarkdownToStreamSchema,
  createMessageJsonToDmSchema,
  createMessageMarkdownToDmSchema,
])

const createMessageSchema = z.union([
  createMessageJsonToStreamSchema,
  createMessageMarkdownToStreamSchema,
  createMessageJsonToDmSchema,
  createMessageMarkdownToDmSchema,
  createMessageE2eToStreamSchema,
])

const updateMessageJsonSchema = z.object({
  contentJson: contentJsonSchema,
  content: z.never().optional(),
  confirmedPrivacyWarning: z.boolean().optional(),
})

const updateMessageMarkdownSchema = z.object({
  content: z.string().min(1, "content is required"),
  contentJson: z.never().optional(),
  confirmedPrivacyWarning: z.boolean().optional(),
})

const updateMessageSchema = z.union([updateMessageJsonSchema, updateMessageMarkdownSchema])

const addReactionSchema = z.object({
  emoji: z.string().min(1, "emoji is required"),
})

const moveMessagesToThreadSchema = z.object({
  sourceStreamId: z.string().min(1, "sourceStreamId is required"),
  targetMessageId: z.string().min(1, "targetMessageId is required"),
  messageIds: z.array(z.string().min(1)).min(1).max(100),
  leaseKey: z.string().min(1, "leaseKey is required"),
})

const validateMoveMessagesToThreadSchema = moveMessagesToThreadSchema.omit({ leaseKey: true })

const referenceAudienceStreamIds = z.array(z.string().min(1)).min(1).max(REFERENCE_AUDIENCE_MAX_STREAM_IDS)
const referenceAudienceSchema = z.union([
  z.object({ streamId: z.string().min(1), streamIds: referenceAudienceStreamIds }),
  z.object({ dmUserId: z.string().min(1), streamIds: referenceAudienceStreamIds }),
])
const _audienceSchemaToType = (d: z.infer<typeof referenceAudienceSchema>): ReferenceAudienceInput => d
const _audienceTypeToSchema = (d: ReferenceAudienceInput): z.infer<typeof referenceAudienceSchema> => d
void _audienceSchemaToType
void _audienceTypeToSchema

export {
  createMessageSchema,
  updateMessageSchema,
  addReactionSchema,
  moveMessagesToThreadSchema,
  validateMoveMessagesToThreadSchema,
  normalizeContent,
}

function normalizeContent(input: z.infer<typeof createPlaintextMessageSchema> | z.infer<typeof updateMessageSchema>): {
  contentJson: JSONContent
  contentMarkdown: string
} {
  if (input.contentJson) {
    return { contentJson: input.contentJson, contentMarkdown: deriveContentMarkdown(input.contentJson) }
  } else {
    const normalizedMarkdown = normalizeMessage(input.content)
    const contentJson = parseMarkdown(normalizedMarkdown, undefined, toEmoji)
    return { contentJson, contentMarkdown: normalizedMarkdown }
  }
}

function serializeMessage(msg: Message) {
  const ciphertext = msg.ciphertext ? msg.ciphertext.toString("base64") : null
  return serializeBigInt({ ...msg, ciphertext })
}

const E2E_PLACEHOLDER_CONTENT_JSON: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: E2E_PLACEHOLDER_CONTENT_MARKDOWN }] }],
}

interface Dependencies {
  pool: Pool
  eventService: EventService
  streamService: StreamService
  enqueuedMessageService: EnqueuedMessageService
  streamConnectionForwardService: StreamConnectionForwardService | null
}

export function createMessageHandlers({
  pool,
  eventService,
  streamService,
  enqueuedMessageService,
  streamConnectionForwardService,
}: Dependencies) {
  function requireForwardService(): StreamConnectionForwardService {
    if (!streamConnectionForwardService) {
      throw new HttpError("The shared channel's host can't be reached from this deployment", {
        status: 503,
        code: StreamConnectionErrorCodes.HOST_UNREACHABLE,
      })
    }
    return streamConnectionForwardService
  }

  async function resolveCopyWrite(workspaceId: string, userId: string, accessible: Stream) {
    if (!accessible.originWorkspaceId) return null
    const { stream } = await streamService.resolveMessageWriteTarget({
      workspaceId,
      userId,
      target: { streamId: accessible.id },
    })
    return { stream, forward: requireForwardService() }
  }

  async function forwardedReactionSequence(
    workspaceId: string,
    streamId: string,
    reaction: { messageId: string; emoji: string; userId: string },
    eventType: "reaction_added" | "reaction_removed"
  ): Promise<string | undefined> {
    const latest = await StreamEventRepository.findLatestReactionEvent(pool, workspaceId, streamId, reaction)
    return latest?.eventType === eventType ? latest.sequence.toString() : undefined
  }

  async function assertDmSharesConfirmed(
    workspaceId: string,
    userId: string,
    data: z.infer<typeof createMessageJsonToDmSchema> | z.infer<typeof createMessageMarkdownToDmSchema>
  ) {
    await ShareService.assertSharesConfirmed({
      contentJson: normalizeContent(data).contentJson,
      targetStreamId: null,
      confirmedPrivacyWarning: data.confirmedPrivacyWarning,
      listAudiences: (streamIds) =>
        streamService.listReferenceAudiences({ workspaceId, userId, target: { dmUserId: data.dmUserId }, streamIds }),
    })
  }

  return {
    async create(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(createMessageSchema, req.body)
      if ("dmUserId" in data) await assertDmSharesConfirmed(workspaceId, userId, data)

      const target = await streamService.resolveMessageWriteTarget({
        workspaceId,
        userId: userId,
        target: "dmUserId" in data ? { dmUserId: data.dmUserId } : { streamId: data.streamId },
      })
      const stream = target.stream
      const streamId = stream.id
      const insertEnqueuedInvocation =
        "enqueue" in data && data.enqueue
          ? (client: PoolClient, message: Message) =>
              enqueuedMessageService.enqueueInTransaction(client, { workspaceId, streamId, userId, message })
          : undefined

      const isE2eStream = stream.e2eEnabled === true
      const isE2eRequest = "ciphertext" in data
      if (isE2eStream !== isE2eRequest) {
        throw new HttpError(
          isE2eStream
            ? "Stream is end-to-end encrypted; send ciphertext, envelope, and e2eVersion"
            : "Stream is not end-to-end encrypted; send plaintext content",
          { status: 400, code: isE2eStream ? "E2E_STREAM_REQUIRES_CIPHERTEXT" : "E2E_PAYLOAD_REQUIRES_E2E_STREAM" }
        )
      }

      if ("ciphertext" in data) {
        const { message } = await eventService.createMessageForPrincipalReturningConversation(
          { kind: "user", userId },
          {
            workspaceId,
            streamId,
            authorId: userId,
            authorType: "user",
            contentJson: E2E_PLACEHOLDER_CONTENT_JSON,
            contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN,
            ciphertext: Buffer.from(data.ciphertext, "base64"),
            envelope: data.envelope,
            e2eVersion: data.e2eVersion,
            attachmentIds: data.attachmentIds && data.attachmentIds.length > 0 ? data.attachmentIds : undefined,
            clientMessageId: data.clientMessageId,
          },
          insertEnqueuedInvocation
        )
        return res.status(201).json({ message: serializeMessage(message) })
      }

      if (target.kind === "copy") {
        if (!data.clientMessageId) throw copyWriteUnsupported("A send into a shared channel needs a clientMessageId")
        if ("enqueue" in data && data.enqueue) {
          throw copyWriteUnsupported("Enqueueing isn't available in a shared channel")
        }
        if (data.metadata || data.conversation) {
          throw copyWriteUnsupported("Metadata and conversation directives aren't available in a shared channel")
        }
        const { contentJson } = normalizeContent(data)
        const message = await requireForwardService().sendMessage({
          workspaceId,
          userId,
          stream,
          clientMessageId: data.clientMessageId,
          contentJson,
          attachmentIds: [...new Set([...(data.attachmentIds ?? []), ...collectAttachmentReferenceIds(contentJson)])],
        })
        return res.status(201).json({ message: serializeMessage(message) })
      }

      const explicitAttachmentIds = data.attachmentIds ?? []

      const { contentJson, contentMarkdown } = normalizeContent(data)
      const inlineRefIds = collectAttachmentReferenceIds(contentJson)
      const attachmentIds = [...new Set([...explicitAttachmentIds, ...inlineRefIds])]

      const { message, conversationId } = await eventService.createMessageForPrincipalReturningConversation(
        { kind: "user", userId },
        {
          workspaceId,
          streamId,
          authorId: userId,
          authorType: "user",
          contentJson,
          contentMarkdown,
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
          clientMessageId: data.clientMessageId,
          metadata: data.metadata,
          conversation: data.conversation,
          confirmedPrivacyWarning: data.confirmedPrivacyWarning,
        },
        insertEnqueuedInvocation
      )

      res.status(201).json({ message: serializeMessage(message), ...(conversationId && { conversationId }) })
    },

    async update(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { messageId } = req.params

      const data = validateRequest(updateMessageSchema, req.body)

      const existing = await eventService.getMessageById(workspaceId, messageId)
      if (!existing) {
        throw new MessageNotFoundError()
      }

      const accessibleStream = await streamService.tryAccess(existing.streamId, workspaceId, userId)
      if (!accessibleStream) {
        throw new MessageNotFoundError()
      }

      if (existing.authorId !== userId) {
        throw new HttpError("Can only edit your own messages", { status: 403, code: "FORBIDDEN" })
      }

      const { contentJson, contentMarkdown } = normalizeContent(data)

      const attachmentIds = collectAttachmentReferenceIds(contentJson)

      const copy = await resolveCopyWrite(workspaceId, userId, accessibleStream)
      if (copy) {
        const edited = await copy.forward.editMessage({
          workspaceId,
          userId,
          stream: copy.stream,
          messageId,
          contentJson,
          attachmentIds,
        })
        return res.json({ message: serializeMessage(edited) })
      }

      const message = await eventService.editMessageForPrincipal(
        { kind: "user", userId },
        {
          workspaceId,
          messageId,
          streamId: existing.streamId,
          contentJson,
          contentMarkdown,
          actorId: userId,
          attachmentIds: attachmentIds.length > 0 ? attachmentIds : undefined,
          confirmedPrivacyWarning: data.confirmedPrivacyWarning,
        }
      )

      if (!message) {
        throw new MessageNotFoundError()
      }

      res.json({ message: serializeMessage(message) })
    },

    async moveToThread(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(moveMessagesToThreadSchema, req.body)

      await streamService.resolveWritableMessageStream({
        workspaceId,
        userId,
        target: { streamId: data.sourceStreamId },
      })

      const moveResult = await eventService.moveMessagesToThreadForPrincipal(
        { kind: "user", userId },
        {
          workspaceId,
          sourceStreamId: data.sourceStreamId,
          targetMessageId: data.targetMessageId,
          messageIds: data.messageIds,
          actorId: userId,
          leaseKey: data.leaseKey,
        }
      )

      res.json({
        sourceStreamId: moveResult.sourceStreamId,
        destinationStreamId: moveResult.destinationStreamId,
        targetMessageId: moveResult.targetMessageId,
        movedMessageIds: moveResult.movedMessageIds,
        thread: moveResult.thread,
        events: moveResult.events,
        removedEventIds: moveResult.removedEventIds,
        sourceTombstoneEvent: moveResult.sourceTombstoneEvent,
      })
    },

    async validateMoveToThread(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const data = validateRequest(validateMoveMessagesToThreadSchema, req.body)

      await streamService.resolveWritableMessageStream({
        workspaceId,
        userId,
        target: { streamId: data.sourceStreamId },
      })

      const validation = await eventService.validateMoveMessagesToThread({
        workspaceId,
        sourceStreamId: data.sourceStreamId,
        targetMessageId: data.targetMessageId,
        messageIds: data.messageIds,
        actorId: userId,
      })

      res.json(validation)
    },

    async referenceAudience(req: Request, res: Response) {
      const data = validateRequest(referenceAudienceSchema, req.body)
      const audiences = await streamService.listReferenceAudiences({
        workspaceId: req.workspaceId!,
        userId: req.user!.id,
        target: "dmUserId" in data ? { dmUserId: data.dmUserId } : { streamId: data.streamId },
        streamIds: data.streamIds,
      })
      const response: ReferenceAudienceResponse = { audiences }
      res.json(response)
    },

    async delete(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { messageId } = req.params

      const existing = await eventService.getMessageById(workspaceId, messageId)
      if (!existing) {
        throw new MessageNotFoundError()
      }

      const accessibleStream = await streamService.tryAccess(existing.streamId, workspaceId, userId)
      if (!accessibleStream) {
        throw new MessageNotFoundError()
      }

      if (existing.authorId !== userId) {
        throw new HttpError("Can only delete your own messages", { status: 403, code: "FORBIDDEN" })
      }

      const copy = await resolveCopyWrite(workspaceId, userId, accessibleStream)
      if (copy) {
        await copy.forward.deleteMessage({ workspaceId, userId, stream: copy.stream, messageId })
        return res.status(204).send()
      }

      await eventService.deleteMessageForPrincipal(
        { kind: "user", userId },
        {
          workspaceId,
          messageId,
          streamId: existing.streamId,
          actorId: userId,
        }
      )

      res.status(204).send()
    },

    async addReaction(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { messageId } = req.params

      const data = validateRequest(addReactionSchema, req.body)

      const shortcode = await requireWorkspaceShortcode(pool, workspaceId, data.emoji)

      const existing = await eventService.getMessageById(workspaceId, messageId)
      if (!existing) {
        throw new MessageNotFoundError()
      }

      const accessibleStream = await streamService.tryAccess(existing.streamId, workspaceId, userId)
      if (!accessibleStream) {
        throw new MessageNotFoundError()
      }

      const copy = await resolveCopyWrite(workspaceId, userId, accessibleStream)
      if (copy) {
        const reacted = await copy.forward.addReaction({
          workspaceId,
          userId,
          stream: copy.stream,
          messageId,
          emoji: shortcode,
        })
        const sequence = await forwardedReactionSequence(
          workspaceId,
          copy.stream.id,
          { messageId, emoji: shortcode, userId },
          "reaction_added"
        )
        return res.json({ message: serializeMessage(reacted), reaction: { emoji: shortcode, userId, sequence } })
      }

      const result = await eventService.addReactionForPrincipal(
        { kind: "user", userId },
        {
          workspaceId,
          messageId,
          streamId: existing.streamId,
          emoji: shortcode,
          userId,
        }
      )

      if (!result) {
        throw new MessageNotFoundError()
      }

      res.json({
        message: serializeMessage(result.message),
        reaction: { emoji: shortcode, userId, sequence: result.sequence?.toString() },
      })
    },

    async removeReaction(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { messageId, emoji } = req.params

      const shortcode = requireRemovableShortcode(emoji)

      const existing = await eventService.getMessageById(workspaceId, messageId)
      if (!existing) {
        throw new MessageNotFoundError()
      }

      const accessibleStream = await streamService.tryAccess(existing.streamId, workspaceId, userId)
      if (!accessibleStream) {
        throw new MessageNotFoundError()
      }

      const copy = await resolveCopyWrite(workspaceId, userId, accessibleStream)
      if (copy) {
        const unreacted = await copy.forward.removeReaction({
          workspaceId,
          userId,
          stream: copy.stream,
          messageId,
          emoji: shortcode,
        })
        const sequence = await forwardedReactionSequence(
          workspaceId,
          copy.stream.id,
          { messageId, emoji: shortcode, userId },
          "reaction_removed"
        )
        return res.json({ message: serializeMessage(unreacted), reaction: { emoji: shortcode, userId, sequence } })
      }

      const result = await eventService.removeReactionForPrincipal(
        { kind: "user", userId },
        {
          workspaceId,
          messageId,
          streamId: existing.streamId,
          emoji: shortcode,
          userId,
        }
      )

      if (!result) {
        throw new MessageNotFoundError()
      }

      res.json({
        message: serializeMessage(result.message),
        reaction: { emoji: shortcode, userId, sequence: result.sequence?.toString() },
      })
    },

    async getHistory(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { messageId } = req.params

      const existing = await eventService.getMessageById(workspaceId, messageId)
      if (!existing || existing.deletedAt) {
        throw new MessageNotFoundError()
      }

      const accessibleStream = await streamService.tryAccess(existing.streamId, workspaceId, userId)
      if (!accessibleStream) {
        throw new MessageNotFoundError()
      }

      const versions = await eventService.getMessageVersions(workspaceId, messageId)
      res.json({ versions: versions.map(serializeBigInt) })
    },

    async listUnsharedReferences(req: Request, res: Response) {
      const references = await eventService.listUnsharedReferences(req.workspaceId!, req.user!.id)
      res.json({ references } satisfies UnsharedReferencesResponse)
    },

    async shareReferences(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { messageId } = req.params

      await eventService.shareUnsharedReferences({ workspaceId, messageId, userId })
      res.status(204).send()
    },
  }
}
