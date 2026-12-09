import { z } from "zod"

export const DOC_AWARENESS_MAX_UPDATE_CHARS = 4096

export const docAwarenessPayloadSchema = z.object({
  workspaceId: z.string().min(1),
  docId: z.string().min(1),
  update: z.string().min(1).max(DOC_AWARENESS_MAX_UPDATE_CHARS),
})

export type DocAwarenessPayload = z.infer<typeof docAwarenessPayloadSchema>
