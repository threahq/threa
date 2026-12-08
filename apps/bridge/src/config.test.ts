import { describe, expect, test } from "bun:test"
import { loadConfig } from "./config"

const env = {
  DATABASE_URL: "postgresql://synthetic/unused",
  BRIDGE_PUBLIC_URL: "https://bridge.synthetic.example",
  SLACK_TENANT_ID: "T0SYNTH00",
  SLACK_CLIENT_ID: "synthetic-client-id",
  SLACK_CLIENT_SECRET: "synthetic-client-secret",
  SLACK_SIGNING_SECRET: "synthetic-signing-secret",
  SLACK_TOKEN_SECRET: "synthetic-token-secret-of-32-chars!",
  MEMORY_BASE_URL: "http://memory.internal:3030",
  MEMORY_INTEGRATION_KEY: "mem_ik_synthetic",
}

describe("bridge configuration", () => {
  test("SLACK_APP_TOKEN turns on Socket Mode and makes SLACK_SIGNING_SECRET optional; a token of another kind is refused", () => {
    const { SLACK_SIGNING_SECRET: _signingSecret, ...withoutSigningSecret } = env
    const slack = (overrides: Record<string, string>) => loadConfig({ ...withoutSigningSecret, ...overrides }).slack

    expect({
      socketMode: slack({ SLACK_APP_TOKEN: "xapp-1-A0SYNTH01-synthetic" }),
      both: slack({ SLACK_APP_TOKEN: "xapp-1-A0SYNTH01-synthetic", SLACK_SIGNING_SECRET: "synthetic-signing-secret" }),
    }).toEqual({
      socketMode: expect.objectContaining({ signingSecret: null, appToken: "xapp-1-A0SYNTH01-synthetic" }),
      both: expect.objectContaining({
        signingSecret: "synthetic-signing-secret",
        appToken: "xapp-1-A0SYNTH01-synthetic",
      }),
    })
    expect(() => loadConfig(withoutSigningSecret)).toThrow(
      "SLACK_SIGNING_SECRET: required unless SLACK_APP_TOKEN is set"
    )
    expect(() => slack({ SLACK_APP_TOKEN: "xoxb-synthetic-bot-token" })).toThrow(
      "SLACK_APP_TOKEN: must be an app-level token (xapp-…) with connections:write"
    )
  })

  test("SLACK_CHANNEL_ALLOWLIST refuses anything but channel ids, a DM's D id included, naming the bad entries", () => {
    const load = (allowlist: string) => () => loadConfig({ ...env, SLACK_CHANNEL_ALLOWLIST: allowlist })
    expect(load("C0SYNTH01, general, U0SYNTHA1, D0SYNTH01")).toThrow(
      "SLACK_CHANNEL_ALLOWLIST: must be comma-separated Slack channel ids (C… or G…); not general, U0SYNTHA1, D0SYNTH01"
    )
    expect(load("c0synth01")).toThrow("SLACK_CHANNEL_ALLOWLIST: must be comma-separated Slack channel ids")
    expect(load(" , ")).toThrow("SLACK_CHANNEL_ALLOWLIST: must be comma-separated Slack channel ids")
  })
})
