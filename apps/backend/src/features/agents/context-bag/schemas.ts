import { z } from "zod"
import { ContextIntents, ContextRefKinds, VIEWPORT_MAX_VISIBLE_IDS, type ContextIntent } from "@threahq/types"

export const contextIntentSchema = z.enum(Object.values(ContextIntents) as [ContextIntent, ...ContextIntent[]])

const threadRefSchema = z.object({
  kind: z.literal(ContextRefKinds.THREAD),
  streamId: z.string().min(1),
  fromMessageId: z.string().min(1).optional(),
  toMessageId: z.string().min(1).optional(),
  originMessageId: z.string().min(1).optional(),
})

const conversationRefSchema = z.object({
  kind: z.literal(ContextRefKinds.CONVERSATION),
  conversationId: z.string().min(1),
  streamId: z.string().min(1),
  originMessageId: z.string().min(1).optional(),
})

const viewportRefSchema = z.object({
  kind: z.literal(ContextRefKinds.VIEWPORT),
  streamId: z.string().min(1),
  visibleMessageIds: z.array(z.string().min(1)).min(1).max(VIEWPORT_MAX_VISIBLE_IDS),
  capturedAt: z.string().datetime(),
})

export const contextRefSchema = z.discriminatedUnion("kind", [
  threadRefSchema,
  conversationRefSchema,
  viewportRefSchema,
])

export const contextBagSchema = z.object({
  intent: contextIntentSchema,
  refs: z.array(contextRefSchema).min(1).max(10),
})
