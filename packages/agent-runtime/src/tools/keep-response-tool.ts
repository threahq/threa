import { tool } from "ai"
import type { Tool } from "ai"
import { z } from "zod"

const KeepResponseSchema = z.object({
  reason: z.string().min(1).describe("Why the existing response is still correct and should remain unchanged"),
})

export function createKeepResponseTool(): Tool<z.infer<typeof KeepResponseSchema>, never> {
  return tool({
    description:
      "Keep the previously sent response unchanged. Use this instead of send_message when no response updates are needed.",
    inputSchema: KeepResponseSchema,
  })
}
