import { z } from "zod"
import { HttpError } from "./errors"

export type RequestValidationError = (error: z.ZodError) => Error

const validationFailed: RequestValidationError = (error) =>
  new HttpError("Validation failed", {
    status: 400,
    code: "VALIDATION_ERROR",
    details: z.flattenError(error).fieldErrors,
  })

export const optionalQueryString = z.string().optional().catch(undefined)

export const rawBodySchema = z.instanceof(Buffer).catch(() => Buffer.alloc(0))

export function validateRequest<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  invalid: RequestValidationError = validationFailed
): z.infer<Schema> {
  const result = schema.safeParse(value)
  if (!result.success) throw invalid(result.error)
  return result.data
}
