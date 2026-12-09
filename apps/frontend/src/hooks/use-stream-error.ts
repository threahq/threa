import { useMemo } from "react"
import { useCoordinatedLoading } from "@/contexts"
import { ApiError } from "@/api/client"
import { useSyncError } from "@/sync/sync-status"

export type StreamErrorType = "not-found" | "forbidden" | "error"

export interface StreamError {
  type: StreamErrorType
  status: number | null
}

function getErrorType(status: number): StreamErrorType {
  switch (status) {
    case 404:
      return "not-found"
    case 403:
      return "forbidden"
    default:
      return "error"
  }
}

export function useStreamError(streamId: string | undefined, queryError?: Error | null): StreamError | null {
  const coordinatedError = useCoordinatedLoading((loading) => (streamId ? loading.getStreamError(streamId) : undefined))
  const syncError = useSyncError(streamId ? `stream:${streamId}` : "__no_stream__")

  return useMemo(() => {
    if (syncError) {
      return {
        type: getErrorType(syncError.status ?? 500),
        status: syncError.status,
      }
    }

    if (coordinatedError) {
      return {
        type: getErrorType(coordinatedError.status),
        status: coordinatedError.status,
      }
    }

    if (queryError) {
      if (ApiError.isApiError(queryError)) {
        return {
          type: getErrorType(queryError.status),
          status: queryError.status,
        }
      }
      return { type: "error", status: null }
    }

    return null
  }, [syncError, coordinatedError, queryError])
}
