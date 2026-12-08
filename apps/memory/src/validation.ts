import { HttpError, type RequestValidationError } from "@threahq/backend-common"

export function invalidRequest(part: string): RequestValidationError {
  return (error) =>
    new HttpError(`Invalid request ${part}`, { status: 400, code: "VALIDATION_ERROR", details: error.issues })
}
