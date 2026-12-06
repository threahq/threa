import type { z } from "zod"
import { HttpError } from "@threahq/backend-common"

export function parseRequest<Schema extends z.ZodType>(schema: Schema, value: unknown, part: string): z.infer<Schema> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    throw new HttpError(`Invalid request ${part}`, {
      status: 400,
      code: "VALIDATION_ERROR",
      details: parsed.error.issues,
    })
  }
  return parsed.data
}
