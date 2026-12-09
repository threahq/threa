import { afterEach, describe, expect, test } from "bun:test"
import { loadConfig } from "./env"

const ORIGINAL_ENV = { ...process.env }

function resetEnv() {
  process.env = { ...ORIGINAL_ENV }
}

function setBaseEnv() {
  process.env.DATABASE_URL = "postgres://localhost:5432/threa_test"
  process.env.SESSION_COOKIE_NAME = "wos_session_test"
  delete process.env.GITHUB_APP_ID
  delete process.env.GITHUB_APP_SLUG
  delete process.env.GITHUB_APP_PRIVATE_KEY
  delete process.env.LINEAR_OAUTH_CLIENT_ID
  delete process.env.LINEAR_OAUTH_CLIENT_SECRET
  delete process.env.LINEAR_OAUTH_REDIRECT_URI
  delete process.env.WORKSPACE_INTEGRATIONS_SECRET
  delete process.env.MEDIACONVERT_ENABLED
  delete process.env.MEDIACONVERT_ROLE_ARN
  delete process.env.MEDIACONVERT_ENDPOINT
  delete process.env.INTERNAL_API_KEY
  delete process.env.ENCLAVE_INTERNAL_API_KEY
  delete process.env.BRIDGE_API_KEY
  delete process.env.WORKSPACE_ROUTER_URL
  delete process.env.CONTROL_PLANE_URL
  delete process.env.REGION
  delete process.env.CLOUDFLARE_REALTIME_APP_ID
  delete process.env.CLOUDFLARE_REALTIME_APP_SECRET
  delete process.env.CLOUDFLARE_REALTIME_API_BASE
  delete process.env.CLOUDFLARE_TURN_KEY_ID
  delete process.env.CLOUDFLARE_TURN_KEY_API_TOKEN
  delete process.env.CLOUDFLARE_TURN_API_BASE
  delete process.env.POSTHOG_PROJECT_TOKEN
  delete process.env.POSTHOG_HOST
  delete process.env.SANDBOX_RUNNER
  delete process.env.SANDBOX_RAILWAY_TOKEN
  delete process.env.SANDBOX_RAILWAY_ENVIRONMENT_ID
  delete process.env.SANDBOX_API_URL
}

afterEach(() => {
  resetEnv()
})

describe("loadConfig Cloudflare TURN", () => {
  test("requires the key id and API token together", () => {
    setBaseEnv()
    process.env.USE_STUB_AUTH = "true"
    process.env.CLOUDFLARE_TURN_KEY_ID = "key"
    expect(() => loadConfig()).toThrow(
      "CLOUDFLARE_TURN_KEY_ID and CLOUDFLARE_TURN_KEY_API_TOKEN must both be set together"
    )
  })
})

describe("loadConfig sandbox runner", () => {
  test("railway needs its token, environment id and API origin", () => {
    setBaseEnv()
    process.env.USE_STUB_AUTH = "true"
    process.env.SANDBOX_RUNNER = "railway"
    process.env.SANDBOX_RAILWAY_TOKEN = "token"
    expect(() => loadConfig()).toThrow(
      "SANDBOX_RUNNER=railway requires SANDBOX_RAILWAY_TOKEN, SANDBOX_RAILWAY_ENVIRONMENT_ID and SANDBOX_API_URL"
    )
  })

  test("docker is refused in production", () => {
    setBaseEnv()
    process.env.NODE_ENV = "production"
    process.env.USE_STUB_AUTH = "false"
    process.env.WORKOS_API_KEY = "key"
    process.env.WORKOS_CLIENT_ID = "client"
    process.env.WORKOS_REDIRECT_URI = "https://app.example.com/callback"
    process.env.WORKOS_COOKIE_PASSWORD = "password"
    process.env.CORS_ALLOWED_ORIGINS = "https://app.example.com"
    process.env.S3_REGION = "eu-north-1"
    process.env.SANDBOX_RUNNER = "docker"
    expect(() => loadConfig()).toThrow("SANDBOX_RUNNER=docker is for dev only")
  })
})

describe("loadConfig stub auth safety", () => {
  test("throws when stub auth is enabled in production", () => {
    setBaseEnv()
    process.env.NODE_ENV = "production"
    process.env.USE_STUB_AUTH = "true"
    process.env.CORS_ALLOWED_ORIGINS = "https://app.example.com"

    expect(() => loadConfig()).toThrow("USE_STUB_AUTH must be false in production")
  })

  test("requires explicit CORS allowlist in production", () => {
    setBaseEnv()
    process.env.NODE_ENV = "production"
    process.env.USE_STUB_AUTH = "false"
    process.env.WORKOS_API_KEY = "key"
    process.env.WORKOS_CLIENT_ID = "client"
    process.env.WORKOS_REDIRECT_URI = "https://app.example.com/callback"
    process.env.WORKOS_COOKIE_PASSWORD = "password"

    expect(() => loadConfig()).toThrow("CORS_ALLOWED_ORIGINS is required in production")
  })
})

describe("loadConfig S3 residency (INV-11)", () => {
  test("requires S3_REGION in production", () => {
    setBaseEnv()
    delete process.env.S3_REGION
    process.env.NODE_ENV = "production"
    process.env.USE_STUB_AUTH = "false"
    process.env.WORKOS_API_KEY = "key"
    process.env.WORKOS_CLIENT_ID = "client"
    process.env.WORKOS_REDIRECT_URI = "https://app.example.com/callback"
    process.env.WORKOS_COOKIE_PASSWORD = "password"
    process.env.CORS_ALLOWED_ORIGINS = "https://app.example.com"

    expect(() => loadConfig()).toThrow("S3_REGION is required in production")
  })
})

describe("loadConfig github app configuration", () => {
  test("throws on partial GitHub integration configuration", () => {
    setBaseEnv()
    process.env.NODE_ENV = "development"
    process.env.USE_STUB_AUTH = "true"
    process.env.GITHUB_APP_ID = "12345"

    expect(() => loadConfig()).toThrow(
      "GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_PRIVATE_KEY, and WORKSPACE_INTEGRATIONS_SECRET must all be set together"
    )
  })

  test("requires a control-plane destination for regional GitHub in production", () => {
    setBaseEnv()
    process.env.NODE_ENV = "production"
    process.env.S3_REGION = "eu-north-1"
    process.env.USE_STUB_AUTH = "false"
    process.env.CORS_ALLOWED_ORIGINS = "https://app.example.com"
    process.env.WORKOS_API_KEY = "key"
    process.env.WORKOS_CLIENT_ID = "client"
    process.env.WORKOS_REDIRECT_URI = "https://app.example.com/callback"
    process.env.WORKOS_COOKIE_PASSWORD = "password"
    process.env.GITHUB_APP_ID = "12345"
    process.env.GITHUB_APP_SLUG = "threa-prod"
    process.env.GITHUB_APP_PRIVATE_KEY = "private-key"
    process.env.WORKSPACE_INTEGRATIONS_SECRET = "test-secret"
    process.env.REGION = "eu-north-1"

    expect(() => loadConfig()).toThrow(
      "CONTROL_PLANE_URL is required for a regional production backend with GitHub enabled"
    )
  })
})

describe("loadConfig MediaConvert configuration", () => {
  test("throws when MediaConvert is enabled without a role ARN", () => {
    setBaseEnv()
    process.env.NODE_ENV = "development"
    process.env.USE_STUB_AUTH = "true"
    process.env.MEDIACONVERT_ENABLED = "true"

    expect(() => loadConfig()).toThrow("MEDIACONVERT_ROLE_ARN is required when MEDIACONVERT_ENABLED=true")
  })
})

describe("loadConfig enclave credential separation (Phase 2.4c, E2EE-22)", () => {
  test("reads the dedicated key and never falls back to INTERNAL_API_KEY", () => {
    setBaseEnv()
    process.env.NODE_ENV = "development"
    process.env.USE_STUB_AUTH = "true"
    process.env.INTERNAL_API_KEY = "shared-key"
    process.env.ENCLAVE_INTERNAL_API_KEY = "enclave-key"

    const config = loadConfig()
    expect(config.internalApiKey).toBe("shared-key")
    expect(config.enclaveInternalApiKey).toBe("enclave-key")
  })

  test("throws when CONTROL_PLANE_URL is set without the dedicated key (INV-11)", () => {
    setBaseEnv()
    process.env.NODE_ENV = "development"
    process.env.USE_STUB_AUTH = "true"
    process.env.CONTROL_PLANE_URL = "http://localhost:3003"
    process.env.REGION = "local"
    process.env.INTERNAL_API_KEY = "shared-key"

    expect(() => loadConfig()).toThrow("ENCLAVE_INTERNAL_API_KEY is required when CONTROL_PLANE_URL is set")
  })
})

describe("loadConfig bridge credential", () => {
  test("should throw when CONTROL_PLANE_URL is set without BRIDGE_API_KEY", () => {
    setBaseEnv()
    process.env.NODE_ENV = "development"
    process.env.USE_STUB_AUTH = "true"
    process.env.CONTROL_PLANE_URL = "http://localhost:3003"
    process.env.REGION = "local"
    process.env.INTERNAL_API_KEY = "shared-key"
    process.env.ENCLAVE_INTERNAL_API_KEY = "enclave-key"

    expect(() => loadConfig()).toThrow("BRIDGE_API_KEY is required when CONTROL_PLANE_URL is set")
  })
})

describe("loadConfig numeric tunables", () => {
  test("refuses to boot on a malformed or zero tunable instead of running the default", () => {
    setBaseEnv()
    process.env.USE_STUB_AUTH = "true"
    process.env.QUEUE_POLL_INTERVAL_MS = "5OO"
    expect(() => loadConfig()).toThrow('QUEUE_POLL_INTERVAL_MS must be a positive integer, got "5OO"')

    process.env.QUEUE_POLL_INTERVAL_MS = "0"
    expect(() => loadConfig()).toThrow('QUEUE_POLL_INTERVAL_MS must be a positive integer, got "0"')
  })

  test("keeps a deliberate zero warm-up and clamps warm-up to the main pool", () => {
    setBaseEnv()
    process.env.USE_STUB_AUTH = "true"
    process.env.DATABASE_POOL_MAX = "6"
    process.env.DATABASE_WARM_POOL_COUNT = "0"
    const disabled = loadConfig().databasePools

    process.env.DATABASE_WARM_POOL_COUNT = "20"
    const clamped = loadConfig().databasePools

    expect({ disabled: disabled.warmCount, clamped: clamped.warmCount, mainMax: clamped.mainMax }).toEqual({
      disabled: 0,
      clamped: 6,
      mainMax: 6,
    })
  })
})
