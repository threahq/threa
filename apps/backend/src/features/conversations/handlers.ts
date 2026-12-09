import { z } from "zod"
import type { Request, Response } from "express"
import type { ConversationService } from "./service"
import type { BoundaryExtractionService } from "@threahq/memory"
import type { BoardExclusionService } from "./board-exclusion-service"
import type { StreamService } from "../streams"
import { setAuditSubjects } from "../access-log"
import {
  CONVERSATION_STATUSES,
  ConversationStatuses,
  StreamTypes,
  MAX_CONVERSATION_TOPIC_LENGTH,
  BOARD_LENSES,
  BOARD_SCOPE_STREAM_TYPES,
  MAX_BOARD_SCOPE_STREAMS,
  MAX_BOARD_SCOPE_LABELS,
} from "@threahq/types"
import { validateRequest } from "@threahq/backend-common"
import { HttpError } from "../../lib/errors"

const listConversationsSchema = z.object({
  status: z.enum(CONVERSATION_STATUSES).optional(),
  limit: z.coerce.number().min(1).max(100).optional(),
})

function csvIdListSchema(max: number, noun: string) {
  return z
    .string()
    .min(1)
    .transform((value) => value.split(",").filter((id) => id.length > 0))
    .refine((ids) => ids.length > 0 && ids.length <= max, {
      message: `${noun} must name 1-${max} ids`,
    })
}

const csvTypeListSchema = z
  .string()
  .min(1)
  .transform((value) => value.split(",").filter((t) => t.length > 0))
  .refine((types) => types.length > 0 && types.every((t) => BOARD_SCOPE_STREAM_TYPES.includes(t as never)), {
    message: `types must be a comma-separated subset of: ${BOARD_SCOPE_STREAM_TYPES.join(", ")}`,
  })

const listWorkspaceConversationsSchema = listConversationsSchema.extend({
  lens: z
    .string()
    .optional()
    .transform((value) =>
      value !== undefined && (BOARD_LENSES as readonly string[]).includes(value)
        ? (value as (typeof BOARD_LENSES)[number])
        : undefined
    ),
  streams: csvIdListSchema(MAX_BOARD_SCOPE_STREAMS, "streams").optional(),
  excludeStreams: csvIdListSchema(MAX_BOARD_SCOPE_STREAMS, "excludeStreams").optional(),
  types: csvTypeListSchema.optional(),
  excludeTypes: csvTypeListSchema.optional(),
  labels: csvIdListSchema(MAX_BOARD_SCOPE_LABELS, "labels").optional(),
  excludeLabels: csvIdListSchema(MAX_BOARD_SCOPE_LABELS, "excludeLabels").optional(),
  archived: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => (value === undefined ? undefined : value === "true")),
  cursor: z.string().min(1).optional(),
})

function decodeBoardCursor(cursor: string | undefined): { lastActivityAt: string; id: string } | undefined {
  if (!cursor) return undefined
  const sep = cursor.indexOf("|")
  const lastActivityAt = sep === -1 ? "" : cursor.slice(0, sep)
  const id = sep === -1 ? "" : cursor.slice(sep + 1)
  if (!lastActivityAt || !id || Number.isNaN(Date.parse(lastActivityAt))) {
    throw new HttpError("Invalid board cursor", { status: 400, code: "INVALID_CURSOR" })
  }
  return { lastActivityAt, id }
}

const reassignMessageParamsSchema = z.object({
  conversationId: z.string().min(1),
  messageId: z.string().min(1),
})

const settleMessageParamsSchema = z.object({
  conversationId: z.string().min(1),
  messageId: z.string().min(1),
})

const splitThreadSchema = z.object({
  threadStreamId: z.string().min(1),
})

const reassignMessagesSchema = z.object({
  streamId: z.string().min(1),
  messageIds: z.array(z.string().min(1)).min(1).max(100),
  targetConversationId: z.string().min(1).nullish(),
})

const proposeSplitParamsSchema = z.object({
  conversationId: z.string().min(1),
})

const applySplitParamsSchema = z.object({
  conversationId: z.string().min(1),
})
const applySplitSchema = z
  .object({
    groups: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(MAX_CONVERSATION_TOPIC_LENGTH),
          summary: z.string().trim().min(1).optional(),
          messageIds: z.array(z.string().min(1)).min(1),
        })
      )
      .min(2)
      .max(50),
  })
  .superRefine((body, ctx) => {
    const all = body.groups.flatMap((g) => g.messageIds)
    if (all.length > 500) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "groups name at most 500 messages in total" })
    }
    if (new Set(all).size !== all.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "each message may appear in only one group" })
    }
  })

const markReadSchema = z.object({
  throughMessageId: z.string().min(1),
})

const markUnreadSchema = z.object({
  fromMessageId: z.string().min(1),
})

const updateConversationParamsSchema = z.object({
  conversationId: z.string().min(1),
})
const regenerateConversationParamsSchema = z
  .object({ workspaceId: z.string().min(1), conversationId: z.string().min(1) })
  .strict()
const regenerateConversationBodySchema = z.object({}).strict()

const updateConversationBodySchema = z
  .object({
    topicSummary: z.string().trim().min(1).max(MAX_CONVERSATION_TOPIC_LENGTH).optional(),
    status: z.enum([ConversationStatuses.ACTIVE, ConversationStatuses.RESOLVED]).optional(),
  })
  .refine((body) => body.topicSummary !== undefined || body.status !== undefined, {
    message: "Provide topicSummary or status",
  })

const hideConversationParamsSchema = z.object({ conversationId: z.string().min(1) })
const muteStreamParamsSchema = z.object({ streamId: z.string().min(1) })

interface Dependencies {
  conversationService: ConversationService
  boundaryExtractionService: BoundaryExtractionService
  boardExclusionService: BoardExclusionService
  streamService: StreamService
}

export function createConversationHandlers({
  conversationService,
  boundaryExtractionService,
  boardExclusionService,
  streamService,
}: Dependencies) {
  return {
    async listByWorkspace(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const query = validateRequest(listWorkspaceConversationsSchema, req.query)

      const result = await conversationService.listByWorkspace(workspaceId, userId, {
        status: query.status,
        lens: query.lens,
        scopeStreamIds: query.streams,
        scopeStreamTypes: query.types,
        excludeStreamIds: query.excludeStreams,
        excludeStreamTypes: query.excludeTypes,
        scopeLabelIds: query.labels,
        excludeLabelIds: query.excludeLabels,
        showArchived: query.archived,
        limit: query.limit,
        cursor: decodeBoardCursor(query.cursor),
      })
      res.json(result)
    },

    async listByStream(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = req.params

      const query = validateRequest(listConversationsSchema, req.query)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const conversations = await conversationService.listByStream(workspaceId, streamId, query)
      res.json({ conversations })
    },

    async getById(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      setAuditSubjects(res, [
        { type: "conversation", id: conversationId },
        { type: "stream", id: conversation.streamId },
      ])
      res.json({ conversation })
    },

    async getMessages(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const messages = await conversationService.getMessages(workspaceId, conversationId)
      setAuditSubjects(res, [
        { type: "conversation", id: conversationId },
        { type: "stream", id: conversation.streamId },
      ])
      res.json({ messages })
    },

    async getBoardMessages(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const messages = await conversationService.getBoardMessages(workspaceId, conversationId)
      setAuditSubjects(res, [
        { type: "conversation", id: conversationId },
        { type: "stream", id: conversation.streamId },
      ])
      res.json({ messages })
    },

    async getBoardPost(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const post = await conversationService.getBoardPostById(workspaceId, conversationId, userId)
      if (!post) {
        return res.status(404).json({ error: "Conversation not found" })
      }
      setAuditSubjects(res, [
        { type: "conversation", id: conversationId },
        { type: "stream", id: conversation.streamId },
      ])
      res.json({ post })
    },

    async reassignMessage(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { conversationId, messageId } = validateRequest(reassignMessageParamsSchema, req.params)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.reassignMessage({ workspaceId, conversationId, messageId, userId })
      res.json(result)
    },

    async settleMessage(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { conversationId, messageId } = validateRequest(settleMessageParamsSchema, req.params)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.settleMessage({ workspaceId, conversationId, messageId, userId })
      res.json(result)
    },

    async reassignMessages(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { streamId, messageIds, targetConversationId } = validateRequest(reassignMessagesSchema, req.body)

      await streamService.validateStreamAccess(streamId, workspaceId, userId)

      const target = targetConversationId
        ? { kind: "existing" as const, conversationId: targetConversationId }
        : { kind: "new" as const }

      const result = await conversationService.reassignMessagesToConversation({
        workspaceId,
        streamId,
        messageIds,
        target,
        actorUserId: userId,
      })
      res.json(result)
    },

    async proposeSplit(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { conversationId } = validateRequest(proposeSplitParamsSchema, req.params)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      const stream = await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)
      if (stream.type === StreamTypes.SCRATCHPAD) {
        throw new HttpError("Scratchpad conversations cannot be split", {
          status: 400,
          code: "SCRATCHPAD_CONVERSATION_TITLE_OWNED_BY_STREAM",
        })
      }

      const proposal = await boundaryExtractionService.proposeSplit(conversationId, workspaceId)
      res.json(proposal)
    },

    async applySplit(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { conversationId } = validateRequest(applySplitParamsSchema, req.params)
      const { groups } = validateRequest(applySplitSchema, req.body)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.applySplit({
        workspaceId,
        streamId: conversation.streamId,
        conversationId,
        groups,
        actorUserId: userId,
      })
      res.json(result)
    },

    async updateConversation(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!

      const { conversationId } = validateRequest(updateConversationParamsSchema, req.params)
      const { topicSummary, status } = validateRequest(updateConversationBodySchema, req.body)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.updateConversation({
        workspaceId,
        conversationId,
        topicSummary,
        status,
        actorUserId: userId,
      })
      res.json(result)
    },

    async regenerateTitle(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = validateRequest(regenerateConversationParamsSchema, req.params)
      validateRequest(regenerateConversationBodySchema, req.body ?? {})
      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }
      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)
      res.json(await conversationService.regenerateTitle({ workspaceId, conversationId, actorUserId: userId }))
    },

    async splitThread(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const { threadStreamId } = validateRequest(splitThreadSchema, req.body)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }

      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.splitThreadIntoConversation({
        workspaceId,
        conversationId,
        threadStreamId,
        actorUserId: userId,
      })
      res.json(result)
    },

    async hideConversation(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = validateRequest(hideConversationParamsSchema, req.params)
      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }
      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)
      const result = await boardExclusionService.hideConversation({ workspaceId, conversationId, userId })
      res.json(result)
    },

    async unhideConversation(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = validateRequest(hideConversationParamsSchema, req.params)
      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }
      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)
      await boardExclusionService.unhideConversation({ workspaceId, conversationId, userId })
      res.json({ ok: true })
    },

    async muteStream(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = validateRequest(muteStreamParamsSchema, req.params)
      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      await boardExclusionService.muteStream({ workspaceId, streamId, userId })
      res.json({ ok: true })
    },

    async unmuteStream(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { streamId } = validateRequest(muteStreamParamsSchema, req.params)
      await streamService.validateStreamAccess(streamId, workspaceId, userId)
      await boardExclusionService.unmuteStream({ workspaceId, streamId, userId })
      res.json({ ok: true })
    },

    async getBoardExclusions(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      res.json(await boardExclusionService.getExclusions(workspaceId, userId))
    },

    async markRead(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const { throughMessageId } = validateRequest(markReadSchema, req.body)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }
      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.markRead({ workspaceId, conversationId, throughMessageId, userId })
      res.json(result)
    },

    async markUnread(req: Request, res: Response) {
      const userId = req.user!.id
      const workspaceId = req.workspaceId!
      const { conversationId } = req.params

      const { fromMessageId } = validateRequest(markUnreadSchema, req.body)

      const conversation = await conversationService.getById(workspaceId, conversationId)
      if (!conversation) {
        return res.status(404).json({ error: "Conversation not found" })
      }
      await streamService.validateStreamAccess(conversation.streamId, workspaceId, userId)

      const result = await conversationService.markUnread({ workspaceId, conversationId, fromMessageId, userId })
      res.json(result)
    },
  }
}
