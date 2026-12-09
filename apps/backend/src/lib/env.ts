import { logger } from "./logger"
import {
  loadPostHogConfig,
  readNonNegativeInt,
  readPositiveInt,
  sessionCookieConfigFromEnv,
} from "@threahq/backend-common"
import type { DatabasePoolSizes, PostHogConfig, SessionCookieConfig, WorkosConfig } from "@threahq/backend-common"
import type { WebSearchEngineKeys } from "@threahq/agent-runtime"

export type { WorkosConfig } from "@threahq/backend-common"

export interface AIConfig {
  openRouterApiKey: string
  /** Direct Anthropic API for `anthropic:` model ids. Empty string leaves them unconfigured. */
  anthropicApiKey: string
  /** SubQ API for `subq:` model ids. Empty string leaves them unconfigured. */
  subqApiKey: string
  /** Keys for the `web_search` engines; each key set runs its engine in parallel with the other. */
  webSearchKeys: WebSearchEngineKeys
  /** Browserbase key: `read_url` reads pages a plain request cannot in a real browser. Empty string disables it. */
  browserbaseApiKey: string
  /** ElevenLabs API key for realtime speech-to-text (voice dictation). Empty string disables voice. */
  elevenLabsApiKey: string
  /** Deepgram API key for realtime speech-to-text. Empty string disables Deepgram as a voice provider. */
  deepgramApiKey: string
}

export interface S3Config {
  bucket: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  /** Optional endpoint for S3-compatible services (MinIO, R2, etc.) */
  endpoint?: string
}

export interface AttachmentSafetyConfig {
  /** Whether malware scanning is enabled for uploaded files. */
  malwareScanEnabled: boolean
}

export interface PushConfig {
  vapidPublicKey: string
  vapidPrivateKey: string
  /** mailto: URI for VAPID identification */
  vapidSubject: string
  enabled: boolean
}

export interface GitHubAppConfig {
  enabled: boolean
  appId: string
  appSlug: string
  privateKey: string
  integrationSecret: string
}

export interface LinearOAuthConfig {
  enabled: boolean
  clientId: string
  clientSecret: string
  /** Global (workspace-less) callback registered with Linear's OAuth app. */
  redirectUri: string
  /** Shared with GitHub: HMAC secret for signing install state round-trips. */
  integrationSecret: string
}

export interface GiphyConfig {
  /** Whether the `/giphy` picker is available — true when GIPHY_API_KEY is set. */
  enabled: boolean
  /** Giphy API key. Empty string disables the feature. */
  apiKey: string
}

export interface CloudflareRealtimeConfig {
  /** CF Realtime (Calls) app id — the SFU application the media plane runs on. */
  appId: string
  /** CF Realtime app secret — the media-plane credential, never shipped to clients. */
  appSecret: string
  /** API base override, for tests/staging. Defaults to CF's production base. */
  apiBase?: string
  /**
   * Whether calls media can be served — true only when the app id + secret pair
   * is present. Absent ⇒ the calls feature responds 503 CALLS_UNAVAILABLE at its
   * HTTP/socket surfaces (deploying without the pair disables calls, breaks
   * nothing).
   */
  enabled: boolean
}

export interface CloudflareTurnConfig {
  keyId: string
  apiToken: string
  apiBase?: string
  enabled: boolean
}

export interface MediaConvertConfig {
  /** IAM role ARN that MediaConvert assumes to access S3 */
  roleArn: string
  /** MediaConvert API endpoint (discovered via DescribeEndpoints, cached at runtime) */
  endpoint?: string
  /** Whether video transcoding is enabled (false in dev/test by default) */
  enabled: boolean
}

export type SandboxRunnerConfig =
  | { kind: "docker" }
  | { kind: "railway"; token: string; environmentId: string; apiUrl: string }

// The broker joins request paths onto this origin, so a path, query or
// credentials here would change where every sandbox call lands.
function parseSandboxApiUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`SANDBOX_API_URL is not a URL: "${value}"`)
  }
  if (url.protocol !== "https:") throw new Error("SANDBOX_API_URL must be https")
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("SANDBOX_API_URL must be an origin, like https://app.threa.io")
  }
  return url.origin
}

function parseSandboxRunner(env: NodeJS.ProcessEnv): SandboxRunnerConfig | null {
  const kind = env.SANDBOX_RUNNER
  if (!kind) return null
  if (kind === "docker") {
    if (env.NODE_ENV === "production") throw new Error("SANDBOX_RUNNER=docker is for dev only")
    return { kind }
  }
  if (kind === "railway") {
    const token = env.SANDBOX_RAILWAY_TOKEN
    const environmentId = env.SANDBOX_RAILWAY_ENVIRONMENT_ID
    // Boxes are outside Threa's network: their API calls go to the public origin.
    const apiUrl = env.SANDBOX_API_URL
    if (!token || !environmentId || !apiUrl) {
      throw new Error(
        "SANDBOX_RUNNER=railway requires SANDBOX_RAILWAY_TOKEN, SANDBOX_RAILWAY_ENVIRONMENT_ID and SANDBOX_API_URL"
      )
    }
    return { kind, token, environmentId, apiUrl: parseSandboxApiUrl(apiUrl) }
  }
  throw new Error(`SANDBOX_RUNNER must be "docker", "railway" or unset, got "${kind}"`)
}

export interface BridgeConfig {
  /**
   * Secret regions present to each other about a shared channel. Its own
   * credential so neither the control-plane key nor the enclave key can read
   * workspace content across organizations.
   */
  apiKey: string
  /** The workspace router's base URL, which lands a call in the region holding the workspace it names. */
  routerUrl: string
}

function parseBridge(env: NodeJS.ProcessEnv): BridgeConfig | null {
  const apiKey = env.BRIDGE_API_KEY
  if (!apiKey) return null
  const routerUrl = env.WORKSPACE_ROUTER_URL
  if (!routerUrl) {
    throw new Error(
      "WORKSPACE_ROUTER_URL is required when BRIDGE_API_KEY is set — a shared channel's region reaches its partners through the router"
    )
  }
  return { apiKey, routerUrl }
}

export interface Config {
  port: number
  databaseUrl: string
  isProduction: boolean
  environment: string
  sessionCookies: SessionCookieConfig
  shutdownTimeoutMs: number
  databasePools: DatabasePoolSizes & { warmCount: number }
  queue: {
    pollIntervalMs: number
    interactiveTokens: number
    lightTokens: number
    heavyTokens: number
    retention: {
      intervalMs: number
      completedRetentionMs: number
      cancelledRetentionMs: number
      dlqRetentionMs: number
      batchSize: number
      maxBatchesPerRun: number
    }
  }
  outbox: {
    fallbackPollMs: number
    retention: { intervalMs: number; retentionMs: number; batchSize: number; maxBatchesPerRun: number }
  }
  accessLog: {
    subscribeCoalesceMs: number | undefined
    retainMonths: number
    aheadMonths: number
    partitionIntervalMs: number
  }
  syncLog: {
    sweepIntervalMs: number | undefined
    sweepDelayMs: number | undefined
    heartbeatIntervalMs: number | undefined
    retentionIntervalMs: number | undefined
    retentionMs: number | undefined
    retentionMinKeep: number | undefined
  }
  perfCaptureRetentionMs: number | undefined
  calls: { sweepIntervalMs: number | undefined; emptyGraceMs: number | undefined }
  streamConnectionSweepIntervalSeconds: number | undefined
  /** Skip graceful shutdown for immediate termination (dev/test environments) */
  fastShutdown: boolean
  workspaceCreationRequiresInvite: boolean
  useStubAuth: boolean
  useStubCompanion: boolean
  useStubBoundaryExtraction: boolean
  /** Stub all AI features (naming, embedding, memo processing) */
  useStubAI: boolean
  /** Allowed CORS origins. In production, must be explicitly configured. */
  corsAllowedOrigins: string[]
  rateLimits: {
    globalMax: number
    authMax: number
  }
  workos: WorkosConfig
  ai: AIConfig
  s3: S3Config
  attachments: AttachmentSafetyConfig
  push: PushConfig
  giphy: GiphyConfig
  github: GitHubAppConfig
  /** GitHub REST API origin (GITHUB_API_URL); unset means api.github.com. Browser tests point it at a stand-in. */
  githubApiBaseUrl?: string
  linear: LinearOAuthConfig
  mediaConvert: MediaConvertConfig
  cloudflareRealtime: CloudflareRealtimeConfig
  cloudflareTurn: CloudflareTurnConfig
  /** Where `run_command` sandboxes run (SANDBOX_RUNNER). `null` withholds the tool. */
  sandboxRunner: SandboxRunnerConfig | null
  /** Control-plane URL for inter-service communication (optional — only needed in multi-region) */
  controlPlaneUrl: string | null
  /** Shared secret for authenticating internal API calls from the control-plane */
  internalApiKey: string | null
  /**
   * Dedicated secret for the enclave↔backend channel — enclave registration,
   * session callbacks, and the backend's assignment calls (Phase 2.4c,
   * E2EE-22). Deliberately distinct from INTERNAL_API_KEY so a shared-key
   * holder (e.g. the bot-runtime) cannot register an EIK and become an SSK
   * wrap recipient. Absent ⇒ the enclave channel is off; required when
   * CONTROL_PLANE_URL is set (INV-11), same as INTERNAL_API_KEY.
   */
  enclaveInternalApiKey: string | null
  /**
   * How regions reach each other about a shared channel (Threa Connect).
   * Required when CONTROL_PLANE_URL is set (INV-11).
   */
  bridge: BridgeConfig | null
  /** This instance's region name (e.g., "eu-north-1") */
  region: string | null
  posthog: PostHogConfig | null
}

const DAY_MS = 24 * 60 * 60 * 1000

export function readCorsAllowedOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  return env.CORS_ALLOWED_ORIGINS
    ? env.CORS_ALLOWED_ORIGINS.split(",").map((s) => s.trim())
    : ["http://localhost:3000", "http://localhost:5173", "http://127.0.0.1:5173"]
}

export function loadConfig(): Config {
  const env = process.env
  const isProduction = env.NODE_ENV === "production"
  const useStubAuth = process.env.USE_STUB_AUTH === "true"

  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required")
  }

  if (isProduction && useStubAuth) {
    throw new Error("USE_STUB_AUTH must be false in production")
  }

  if (isProduction && !process.env.CORS_ALLOWED_ORIGINS) {
    throw new Error("CORS_ALLOWED_ORIGINS is required in production")
  }

  // INV-11: the us-east-1 dev fallback must never reach production — a missing
  // S3_REGION would silently re-home attachments outside the workspace's region.
  if (isProduction && !process.env.S3_REGION) {
    throw new Error("S3_REGION is required in production")
  }

  if (!useStubAuth) {
    const required = ["WORKOS_API_KEY", "WORKOS_CLIENT_ID", "WORKOS_REDIRECT_URI", "WORKOS_COOKIE_PASSWORD"]
    const missing = required.filter((key) => !process.env[key])
    if (missing.length > 0) {
      throw new Error(`Missing required environment variables: ${missing.join(", ")}`)
    }
  }

  const useStubCompanion = process.env.USE_STUB_COMPANION === "true"
  const useStubBoundaryExtraction = process.env.USE_STUB_BOUNDARY_EXTRACTION === "true"
  const useStubAI = process.env.USE_STUB_AI === "true"
  const fastShutdown = process.env.FAST_SHUTDOWN === "true"

  const corsAllowedOrigins = readCorsAllowedOrigins(env)
  const mainPoolMax = readPositiveInt(env, "DATABASE_POOL_MAX", 30)

  const config: Config = {
    port: readPositiveInt(env, "PORT", 3001),
    databaseUrl: process.env.DATABASE_URL,
    isProduction,
    environment: env.NODE_ENV || "development",
    sessionCookies: sessionCookieConfigFromEnv(env),
    shutdownTimeoutMs: readPositiveInt(env, "SHUTDOWN_TIMEOUT_MS", 15_000),
    databasePools: {
      mainMax: mainPoolMax,
      listenMax: readPositiveInt(env, "DATABASE_LISTEN_POOL_MAX", 12),
      realtimeMax: readPositiveInt(env, "DATABASE_REALTIME_POOL_MAX", 8),
      warmCount: Math.min(readNonNegativeInt(env, "DATABASE_WARM_POOL_COUNT", 15), mainPoolMax),
    },
    queue: {
      pollIntervalMs: readPositiveInt(env, "QUEUE_POLL_INTERVAL_MS", 500),
      interactiveTokens: readPositiveInt(env, "QUEUE_INTERACTIVE_TOKENS", 6),
      lightTokens: readPositiveInt(env, "QUEUE_LIGHT_TOKENS", 6),
      heavyTokens: readPositiveInt(env, "QUEUE_HEAVY_TOKENS", 3),
      retention: {
        intervalMs: readPositiveInt(env, "QUEUE_RETENTION_INTERVAL_MS", 3600000),
        completedRetentionMs: readPositiveInt(env, "QUEUE_RETENTION_COMPLETED_MS", 7 * DAY_MS),
        cancelledRetentionMs: readPositiveInt(env, "QUEUE_RETENTION_CANCELLED_MS", 30 * DAY_MS),
        dlqRetentionMs: readPositiveInt(env, "QUEUE_RETENTION_DLQ_MS", 90 * DAY_MS),
        batchSize: readPositiveInt(env, "QUEUE_RETENTION_BATCH_SIZE", 5000),
        maxBatchesPerRun: readPositiveInt(env, "QUEUE_RETENTION_MAX_BATCHES_PER_RUN", 20),
      },
    },
    outbox: {
      fallbackPollMs: readPositiveInt(env, "OUTBOX_FALLBACK_POLL_MS", 2000),
      retention: {
        intervalMs: readPositiveInt(env, "OUTBOX_RETENTION_INTERVAL_MS", 300000),
        retentionMs: readPositiveInt(env, "OUTBOX_RETENTION_WINDOW_MS", 7 * DAY_MS),
        batchSize: readPositiveInt(env, "OUTBOX_RETENTION_BATCH_SIZE", 1000),
        maxBatchesPerRun: readPositiveInt(env, "OUTBOX_RETENTION_MAX_BATCHES_PER_RUN", 10),
      },
    },
    accessLog: {
      subscribeCoalesceMs: readPositiveInt(env, "ACCESS_LOG_SUBSCRIBE_COALESCE_MS"),
      retainMonths: readPositiveInt(env, "ACCESS_LOG_RETENTION_MONTHS", 13),
      aheadMonths: readPositiveInt(env, "ACCESS_LOG_PARTITION_AHEAD_MONTHS", 2),
      partitionIntervalMs: readPositiveInt(env, "ACCESS_LOG_PARTITION_INTERVAL_MS", 6 * 60 * 60 * 1000),
    },
    syncLog: {
      sweepIntervalMs: readPositiveInt(env, "SYNC_LOG_SWEEP_INTERVAL_MS"),
      sweepDelayMs: readPositiveInt(env, "SYNC_LOG_SWEEP_DELAY_MS"),
      heartbeatIntervalMs: readPositiveInt(env, "SYNC_HEARTBEAT_INTERVAL_MS"),
      retentionIntervalMs: readPositiveInt(env, "SYNC_LOG_RETENTION_INTERVAL_MS"),
      retentionMs: readPositiveInt(env, "SYNC_LOG_RETENTION_MS"),
      retentionMinKeep: readPositiveInt(env, "SYNC_LOG_RETENTION_MIN_KEEP"),
    },
    perfCaptureRetentionMs: readPositiveInt(env, "PERF_CAPTURE_RETENTION_MS"),
    calls: {
      sweepIntervalMs: readPositiveInt(env, "CALL_SWEEP_INTERVAL_MS"),
      emptyGraceMs: readPositiveInt(env, "CALL_EMPTY_GRACE_MS"),
    },
    streamConnectionSweepIntervalSeconds: readPositiveInt(env, "STREAM_CONNECTION_SWEEP_INTERVAL_SECONDS"),
    fastShutdown,
    workspaceCreationRequiresInvite: process.env.WORKSPACE_CREATION_SKIP_INVITE !== "true",
    useStubAuth,
    useStubCompanion,
    useStubBoundaryExtraction,
    useStubAI,
    corsAllowedOrigins,
    sandboxRunner: parseSandboxRunner(process.env),
    rateLimits: {
      globalMax: readPositiveInt(env, "GLOBAL_RATE_LIMIT_MAX", 300),
      authMax: readPositiveInt(env, "AUTH_RATE_LIMIT_MAX", 20),
    },
    workos: {
      apiKey: process.env.WORKOS_API_KEY || "",
      clientId: process.env.WORKOS_CLIENT_ID || "",
      redirectUri: process.env.WORKOS_REDIRECT_URI || "",
      cookiePassword: process.env.WORKOS_COOKIE_PASSWORD || "",
    },
    ai: {
      openRouterApiKey: process.env.OPENROUTER_API_KEY || "",
      anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
      subqApiKey: process.env.SUBQ_API_KEY || "",
      webSearchKeys: {
        exa: process.env.EXA_API_KEY || undefined,
        serper: process.env.SERPER_API_KEY || undefined,
      },
      browserbaseApiKey: process.env.BROWSERBASE_API_KEY || "",
      elevenLabsApiKey: process.env.ELEVENLABS_API_KEY || "",
      deepgramApiKey: process.env.DEEPGRAM_API_KEY || "",
    },
    s3: {
      bucket: process.env.S3_BUCKET || "threa-uploads",
      region: process.env.S3_REGION || "us-east-1",
      accessKeyId: process.env.S3_ACCESS_KEY_ID || "",
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || "",
      endpoint: process.env.S3_ENDPOINT,
    },
    attachments: {
      malwareScanEnabled: process.env.ATTACHMENT_MALWARE_SCAN_ENABLED !== "false",
    },
    push: {
      vapidPublicKey: process.env.VAPID_PUBLIC_KEY || "",
      vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || "",
      vapidSubject: process.env.VAPID_SUBJECT || "",
      enabled: !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT),
    },
    giphy: {
      enabled: !!process.env.GIPHY_API_KEY,
      apiKey: process.env.GIPHY_API_KEY || "",
    },
    github: {
      enabled: !!(
        process.env.GITHUB_APP_ID &&
        process.env.GITHUB_APP_SLUG &&
        process.env.GITHUB_APP_PRIVATE_KEY &&
        process.env.WORKSPACE_INTEGRATIONS_SECRET
      ),
      appId: process.env.GITHUB_APP_ID || "",
      appSlug: process.env.GITHUB_APP_SLUG || "",
      privateKey: (process.env.GITHUB_APP_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
      integrationSecret: process.env.WORKSPACE_INTEGRATIONS_SECRET || "",
    },
    githubApiBaseUrl: process.env.GITHUB_API_URL || undefined,
    linear: {
      enabled: !!(
        process.env.LINEAR_OAUTH_CLIENT_ID &&
        process.env.LINEAR_OAUTH_CLIENT_SECRET &&
        process.env.LINEAR_OAUTH_REDIRECT_URI &&
        process.env.WORKSPACE_INTEGRATIONS_SECRET
      ),
      clientId: process.env.LINEAR_OAUTH_CLIENT_ID || "",
      clientSecret: process.env.LINEAR_OAUTH_CLIENT_SECRET || "",
      redirectUri: process.env.LINEAR_OAUTH_REDIRECT_URI || "",
      integrationSecret: process.env.WORKSPACE_INTEGRATIONS_SECRET || "",
    },
    mediaConvert: {
      roleArn: process.env.MEDIACONVERT_ROLE_ARN || "",
      endpoint: process.env.MEDIACONVERT_ENDPOINT || undefined,
      enabled: process.env.MEDIACONVERT_ENABLED === "true",
    },
    cloudflareRealtime: {
      appId: process.env.CLOUDFLARE_REALTIME_APP_ID || "",
      appSecret: process.env.CLOUDFLARE_REALTIME_APP_SECRET || "",
      apiBase: process.env.CLOUDFLARE_REALTIME_API_BASE || undefined,
      enabled: !!(process.env.CLOUDFLARE_REALTIME_APP_ID && process.env.CLOUDFLARE_REALTIME_APP_SECRET),
    },
    cloudflareTurn: {
      keyId: process.env.CLOUDFLARE_TURN_KEY_ID || "",
      apiToken: process.env.CLOUDFLARE_TURN_KEY_API_TOKEN || "",
      apiBase: process.env.CLOUDFLARE_TURN_API_BASE || undefined,
      enabled: !!(process.env.CLOUDFLARE_TURN_KEY_ID && process.env.CLOUDFLARE_TURN_KEY_API_TOKEN),
    },
    controlPlaneUrl: process.env.CONTROL_PLANE_URL || null,
    internalApiKey: process.env.INTERNAL_API_KEY || null,
    enclaveInternalApiKey: process.env.ENCLAVE_INTERNAL_API_KEY || null,
    bridge: parseBridge(process.env),
    region: process.env.REGION || null,
    posthog: loadPostHogConfig(
      {
        POSTHOG_PROJECT_TOKEN: process.env.POSTHOG_PROJECT_TOKEN,
        POSTHOG_HOST: process.env.POSTHOG_HOST,
        POSTHOG_LOGS_LEVEL: process.env.POSTHOG_LOGS_LEVEL,
      },
      { isProduction, service: "backend" }
    ),
  }

  // Validate co-presence: VAPID vars must all be set or all be absent (INV-11)
  const vapidVars = [process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY, process.env.VAPID_SUBJECT]
  const vapidSetCount = vapidVars.filter(Boolean).length
  if (vapidSetCount > 0 && vapidSetCount < 3) {
    throw new Error(
      "VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT must all be set together — push notifications require all three"
    )
  }

  const githubVars = [
    process.env.GITHUB_APP_ID,
    process.env.GITHUB_APP_SLUG,
    process.env.GITHUB_APP_PRIVATE_KEY,
    process.env.WORKSPACE_INTEGRATIONS_SECRET,
  ]
  const githubSetCount = githubVars.filter(Boolean).length
  if (githubSetCount > 0 && githubSetCount < githubVars.length) {
    throw new Error(
      "GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY, and WORKSPACE_INTEGRATIONS_SECRET must all be set together"
    )
  }

  // Linear OAuth credentials must be co-present. WORKSPACE_INTEGRATIONS_SECRET is shared with
  // GitHub and excluded from the per-provider check so either provider can be enabled alone.
  const linearProviderVars = [
    process.env.LINEAR_OAUTH_CLIENT_ID,
    process.env.LINEAR_OAUTH_CLIENT_SECRET,
    process.env.LINEAR_OAUTH_REDIRECT_URI,
  ]
  const linearSetCount = linearProviderVars.filter(Boolean).length
  if (linearSetCount > 0 && linearSetCount < linearProviderVars.length) {
    throw new Error(
      "LINEAR_OAUTH_CLIENT_ID, LINEAR_OAUTH_CLIENT_SECRET, and LINEAR_OAUTH_REDIRECT_URI must all be set together"
    )
  }
  if (linearSetCount === linearProviderVars.length && !process.env.WORKSPACE_INTEGRATIONS_SECRET) {
    throw new Error("WORKSPACE_INTEGRATIONS_SECRET is required when Linear OAuth credentials are configured")
  }

  // Validate co-presence: the CF Realtime app id + secret must both be set or
  // both be absent (INV-11). The secret is the media-plane credential; one
  // without the other is a misconfiguration that would silently half-enable
  // calls. Absent pair ⇒ calls surfaces answer 503 CALLS_UNAVAILABLE.
  const cfRealtimeVars = [process.env.CLOUDFLARE_REALTIME_APP_ID, process.env.CLOUDFLARE_REALTIME_APP_SECRET]
  const cfRealtimeSetCount = cfRealtimeVars.filter(Boolean).length
  if (cfRealtimeSetCount > 0 && cfRealtimeSetCount < cfRealtimeVars.length) {
    throw new Error(
      "CLOUDFLARE_REALTIME_APP_ID and CLOUDFLARE_REALTIME_APP_SECRET must both be set together — the calls media plane needs the app id and its secret"
    )
  }

  const cfTurnVars = [process.env.CLOUDFLARE_TURN_KEY_ID, process.env.CLOUDFLARE_TURN_KEY_API_TOKEN]
  const cfTurnSetCount = cfTurnVars.filter(Boolean).length
  if (cfTurnSetCount === 1) {
    throw new Error("CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_API_TOKEN must both be set together")
  }

  if (config.mediaConvert.enabled && !config.mediaConvert.roleArn) {
    throw new Error("MEDIACONVERT_ROLE_ARN is required when MEDIACONVERT_ENABLED=true")
  }
  if (!config.mediaConvert.enabled && (config.mediaConvert.roleArn || config.mediaConvert.endpoint)) {
    throw new Error("MEDIACONVERT_ENABLED=true is required when MediaConvert role ARN or endpoint is configured")
  }

  // A production GitHub integration emits durable route-sync events whenever a
  // region is set. Without CP those events would be acknowledged as no-ops and
  // installations would silently receive no webhooks (INV-11).
  if (isProduction && config.github.enabled && config.region && !config.controlPlaneUrl) {
    throw new Error(
      "CONTROL_PLANE_URL is required for a regional production backend with GitHub enabled — route-sync events need a control-plane destination"
    )
  }

  // Close the NEITHER-set hole: with GitHub enabled but neither REGION nor
  // CONTROL_PLANE_URL, a production backend boots webhook-less — route-sync events
  // are never emitted and installations silently receive no live previews, with no
  // boot signal. Require the pair in production (INV-11). Scoped to the neither-set
  // case so the CP-set/region-missing case keeps its precise message below.
  // Non-production keeps working with both or neither set (dev/test).
  if (isProduction && config.github.enabled && !config.region && !config.controlPlaneUrl) {
    throw new Error(
      "REGION and CONTROL_PLANE_URL are required for a production backend with GitHub enabled — GitHub webhook routes register per region, so without them the backend boots silently webhook-less"
    )
  }

  // Validate co-presence: REGION and INTERNAL_API_KEY are required when CONTROL_PLANE_URL is set (INV-11)
  if (config.controlPlaneUrl && !config.region) {
    throw new Error(
      "REGION is required when CONTROL_PLANE_URL is set — shadow sync needs to know this instance's region"
    )
  }
  if (config.controlPlaneUrl && !config.internalApiKey) {
    throw new Error(
      "INTERNAL_API_KEY is required when CONTROL_PLANE_URL is set — inter-service calls need authentication"
    )
  }

  // Phase 2.4c (E2EE-22): a prod-shaped backend must carry the dedicated
  // enclave credential — silently booting without it would unmount the enclave
  // routes and break registration/heartbeats without a loud signal (INV-11).
  if (config.controlPlaneUrl && !config.enclaveInternalApiKey) {
    throw new Error(
      "ENCLAVE_INTERNAL_API_KEY is required when CONTROL_PLANE_URL is set — the enclave channel runs on its own credential, distinct from INTERNAL_API_KEY"
    )
  }

  if (config.controlPlaneUrl && !config.bridge) {
    throw new Error("BRIDGE_API_KEY is required when CONTROL_PLANE_URL is set — shared channels replicate on it")
  }

  if (useStubAuth) {
    logger.warn("Using stub auth service - NOT FOR PRODUCTION")
    if (config.workspaceCreationRequiresInvite) {
      logger.warn(
        "USE_STUB_AUTH is enabled while workspace creation invite checks are enabled; stub auth cannot verify WorkOS invites and will allow workspace creation. Set WORKSPACE_CREATION_SKIP_INVITE=true to make the bypass explicit."
      )
    }
  }

  if (useStubCompanion) {
    logger.warn("Using stub companion service - NOT FOR PRODUCTION")
  }

  if (useStubBoundaryExtraction) {
    logger.warn("Using stub boundary extraction - NOT FOR PRODUCTION")
  }

  if (useStubAI) {
    logger.warn("Using stub AI services (naming, embedding, memo) - NOT FOR PRODUCTION")
  }

  return config
}
