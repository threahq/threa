import { describe, expect, test } from "bun:test"

import { loadPostHogConfig } from "./config"

describe("loadPostHogConfig", () => {
  test("should return a config when both token and host are set", () => {
    const config = loadPostHogConfig(
      { POSTHOG_PROJECT_TOKEN: " phc_abc ", POSTHOG_HOST: " https://eu.i.posthog.com " },
      { isProduction: false, service: "backend" }
    )

    expect(config).toEqual({ projectToken: "phc_abc", host: "https://eu.i.posthog.com", logsLevel: null })
  })

  test("should throw when POSTHOG_LOGS_LEVEL is not a pino level", () => {
    expect(() =>
      loadPostHogConfig(
        {
          POSTHOG_PROJECT_TOKEN: "phc_abc",
          POSTHOG_HOST: "https://eu.i.posthog.com",
          POSTHOG_LOGS_LEVEL: "verbose",
        },
        { isProduction: false, service: "backend" }
      )
    ).toThrow('POSTHOG_LOGS_LEVEL must be one of trace, debug, info, warn, error, fatal — got "verbose"')
  })

  test("should throw when the token is set without a host", () => {
    expect(() =>
      loadPostHogConfig({ POSTHOG_PROJECT_TOKEN: "phc_abc" }, { isProduction: false, service: "backend" })
    ).toThrow(
      "POSTHOG_HOST is required when POSTHOG_PROJECT_TOKEN is set — the host is region-bound (https://eu.i.posthog.com or https://us.i.posthog.com)"
    )
  })
})
