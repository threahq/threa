import type { WebSearchEngineKeys } from "@threahq/agent-runtime/runtime"

export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1"

export interface EnclaveConfig {
  port: number
  backendBaseUrl: string
  internalApiKey: string
  heartbeatIntervalMs: number
  claimPollIntervalMs: number
  claimLongPollMs: number
  maxConcurrentSessions: number
  sourceCommitSha: string
  buildHash: string
  openRouterApiKey: string
  openRouterBaseUrl: string
  webSearchKeys: WebSearchEngineKeys
}

function positiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`)
  }
  return n
}

export function loadEnclaveConfig(): EnclaveConfig {
  const required = ["ENCLAVE_INTERNAL_API_KEY", "BACKEND_BASE_URL", "OPENROUTER_API_KEY"]
  const missing = required.filter((k) => !process.env[k])
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(", ")}`)
  }

  return {
    port: positiveIntEnv("PORT", 3011),
    backendBaseUrl: process.env.BACKEND_BASE_URL!.replace(/\/$/, ""),
    internalApiKey: process.env.ENCLAVE_INTERNAL_API_KEY!,
    heartbeatIntervalMs: positiveIntEnv("ENCLAVE_HEARTBEAT_INTERVAL_MS", 30_000),
    claimPollIntervalMs: positiveIntEnv("ENCLAVE_CLAIM_POLL_INTERVAL_MS", 1_500),
    claimLongPollMs: positiveIntEnv("ENCLAVE_CLAIM_LONG_POLL_MS", 25_000),
    maxConcurrentSessions: positiveIntEnv("ENCLAVE_MAX_CONCURRENT_SESSIONS", 8),
    sourceCommitSha: process.env.GIT_SHA || "unknown",
    buildHash: process.env.BUILD_HASH || "unknown",
    openRouterApiKey: process.env.OPENROUTER_API_KEY!,
    openRouterBaseUrl: (process.env.OPENROUTER_BASE_URL || OPENROUTER_DEFAULT_BASE_URL).replace(/\/$/, ""),
    webSearchKeys: {
      exa: process.env.EXA_API_KEY || undefined,
      serper: process.env.SERPER_API_KEY || undefined,
    },
  }
}
