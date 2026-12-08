import { HttpError, type RequestValidationError } from "@threahq/backend-common"

export const invalidRequest: RequestValidationError = () =>
  new HttpError("Invalid request", { status: 400, code: "VALIDATION_ERROR" })
