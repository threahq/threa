import { isRecoverableBootstrapError } from "./query-load-state"

const MAX_BOOTSTRAP_RETRIES = 2
const BOOTSTRAP_RETRY_BASE_DELAY_MS = 500
const BOOTSTRAP_RETRY_MAX_DELAY_MS = 4000

export function bootstrapRetry(failureCount: number, error: Error): boolean {
  if (!isRecoverableBootstrapError(error)) return false
  return failureCount < MAX_BOOTSTRAP_RETRIES
}

export function bootstrapRetryDelay(attempt: number): number {
  return Math.min(BOOTSTRAP_RETRY_BASE_DELAY_MS * 2 ** attempt, BOOTSTRAP_RETRY_MAX_DELAY_MS)
}

export const STREAM_BOOTSTRAP_QUERY_OPTIONS = {
  staleTime: Infinity,
  gcTime: Infinity,
  retry: bootstrapRetry,
  retryDelay: bootstrapRetryDelay,
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  structuralSharing: false,
} as const
