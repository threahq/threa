import { afterEach, describe, expect, test } from "bun:test"
import { loadControlPlaneConfig } from "./config"

const ORIGINAL_ENV = { ...process.env }

function resetEnv() {
  process.env = { ...ORIGINAL_ENV }
}

function setBaseEnv() {
  process.env.DATABASE_URL = "postgres://localhost:5432/threa_control_plane_test"
  process.env.INTERNAL_API_KEY = "test-internal-key"
  process.env.USE_STUB_AUTH = "true"
  process.env.SESSION_COOKIE_NAME = "wos_session_test"
  delete process.env.NODE_ENV
  delete process.env.POSTHOG_PROJECT_TOKEN
  delete process.env.POSTHOG_HOST
}

afterEach(() => {
  resetEnv()
})

describe("loadControlPlaneConfig PostHog wiring", () => {
  test("should throw when only POSTHOG_PROJECT_TOKEN is set", () => {
    setBaseEnv()
    process.env.POSTHOG_PROJECT_TOKEN = "phc_test"

    expect(() => loadControlPlaneConfig()).toThrow("POSTHOG_HOST is required")
  })
})
