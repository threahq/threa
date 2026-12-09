import { StreamConnectionErrorCodes } from "@threahq/types"
import { HttpError } from "../../lib/errors"

export function connectionNotFound(): HttpError {
  return new HttpError("Connection not found", { status: 404, code: StreamConnectionErrorCodes.NOT_FOUND })
}

export function writeRefused(reason: string): HttpError {
  return new HttpError(reason, { status: 403, code: StreamConnectionErrorCodes.WRITE_REFUSED })
}

export function copyWriteUnsupported(reason: string): HttpError {
  return new HttpError(reason, { status: 400, code: StreamConnectionErrorCodes.COPY_WRITE_UNSUPPORTED })
}

export function hostUnreachable(reason: string): HttpError {
  return new HttpError(reason, { status: 503, code: StreamConnectionErrorCodes.HOST_UNREACHABLE })
}

export function isHostUnreachable(error: unknown): boolean {
  return error instanceof HttpError && error.code === StreamConnectionErrorCodes.HOST_UNREACHABLE
}
