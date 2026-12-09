export const PROD = {
  frontendUrl: "https://app.threa.io",
  githubRepo: "threahq/threa",
  revisionServices: ["backend", "control-plane", "enclave", "db-read-proxy"] as const,
  logServices: ["backend", "control-plane", "enclave", "db-read-proxy"] as const,
  frontendWorkflows: { ci: "CI", deploy: "Deploy Cloudflare" },
} as const

export const THRESHOLDS = {
  slowHttpMs: 2_000,
  outboxLagWarn: 500,
  listenerStaleMs: 6 * 60 * 60 * 1000,
  queueReadyAgeWarnSec: 5 * 60,
  agentHeartbeatStaleSec: 5 * 60,
  memoryGrowthWarnMultiplier: 1.5,
  cpuGrowthWarnMultiplier: 2,
  logRateWarnMultiplier: 2,
  logRateAbsoluteFloor: 10,
  minWindowMs: 30 * 60 * 1000,
  verifyIntervalMs: 60_000,
  verifyTimeoutMs: 40 * 60 * 1000,
  watchIntervalMs: 5 * 60 * 1000,
  watchDurationMs: 60 * 60 * 1000,
  logsDefaultSinceMs: 60 * 60 * 1000,
  logFetchLimit: 1_000,
  pushTransportMinSample: 20,
  pushTransportFailureRate: 0.1,
  pushBacklogOverdueSec: 5 * 60,
  pushReceiptCohortWindowMs: 24 * 60 * 60 * 1000,
  pushReceiptMinSample: 30,
  pushReceiptFloor: 0.5,
  pushReceiptDropPoints: 0.15,
  pushCreationFailedRate: 0.1,
} as const

export const KNOWN_LOG_NOISE: ReadonlyArray<{ pattern: RegExp; why: string }> = [
  {
    pattern: /DeprecationWarning: Calling client\.query\(\) when the client is already executing/,
    why: "pg@8 deprecation printed once per boot",
  },
  { pattern: /Use `bun --trace-warnings/, why: "second line of the same node warning" },
]

export const DECOMMISSIONED_LISTENERS: ReadonlyArray<{ id: string; why: string }> = [
  { id: "naming", why: "superseded by dynamic-naming; listener removed in 191c49cc (#1807)" },
]

export const CREDENTIAL_KEYS = [
  "RAILWAY_READONLY_TOKEN",
  "DB_READ_PROXY_URL",
  "DB_READ_PROXY_SECRET",
  "THREA_PROD_BASE_URL",
  "THREA_PROD_READ_ONLY_API_KEY",
  "THREA_PROD_DEFAULT_WORKSPACE",
] as const
export type CredentialKey = (typeof CREDENTIAL_KEYS)[number]
export const AGENT_ENV_FILE = "~/.threa.env.agents"
