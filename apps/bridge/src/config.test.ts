import { describe, expect, test } from "bun:test"
import { loadConfig } from "./config"
import { ChannelAllowlist } from "./slack/allowlist"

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
  test("reads every value, with the port defaulting to 3031 and memory sign-in off unless MEMORY_PUBLIC_URL is set", () => {
    expect(loadConfig({ ...env, MEMORY_PUBLIC_URL: "https://memory.synthetic.example" }).memory.publicUrl).toBe(
      "https://memory.synthetic.example"
    )
    expect(loadConfig(env)).toEqual({
      databaseUrl: "postgresql://synthetic/unused",
      port: 3031,
      publicUrl: "https://bridge.synthetic.example",
      slack: {
        tenantId: "T0SYNTH00",
        clientId: "synthetic-client-id",
        clientSecret: "synthetic-client-secret",
        signingSecret: "synthetic-signing-secret",
        tokenSecret: "synthetic-token-secret-of-32-chars!",
      },
      channelAllowlist: new ChannelAllowlist(null),
      memory: { baseUrl: "http://memory.internal:3030", integrationKey: "mem_ik_synthetic", publicUrl: null },
    })
  })

  test("names each missing variable", () => {
    expect(() => loadConfig({})).toThrow(
      /DATABASE_URL.*BRIDGE_PUBLIC_URL.*SLACK_TENANT_ID.*SLACK_CLIENT_ID.*SLACK_CLIENT_SECRET.*SLACK_SIGNING_SECRET.*SLACK_TOKEN_SECRET.*MEMORY_BASE_URL.*MEMORY_INTEGRATION_KEY/
    )
  })

  test("refuses malformed values, naming the variable", () => {
    const load = (overrides: Record<string, string>) => () => loadConfig({ ...env, ...overrides })
    expect(load({ BRIDGE_PUBLIC_URL: "https://bridge.synthetic.example/slack" })).toThrow(
      "BRIDGE_PUBLIC_URL: must be an origin"
    )
    expect(load({ MEMORY_BASE_URL: "ftp://memory.internal" })).toThrow("MEMORY_BASE_URL")
    expect(load({ MEMORY_PUBLIC_URL: "https://memory.synthetic.example/connect" })).toThrow(
      "MEMORY_PUBLIC_URL: must be an origin"
    )
    expect(load({ SLACK_TENANT_ID: "C0SYNTH01" })).toThrow("SLACK_TENANT_ID: must be a Slack enterprise id")
    expect(load({ SLACK_TOKEN_SECRET: "short" })).toThrow("SLACK_TOKEN_SECRET: must be at least 32 characters")
    expect(load({ MEMORY_INTEGRATION_KEY: "mem_pk_synthetic" })).toThrow(
      "MEMORY_INTEGRATION_KEY: must be a memory integration key"
    )
    expect(load({ PORT: "not-a-port" })).toThrow("PORT")
  })

  test("SLACK_CHANNEL_ALLOWLIST: unset or blank allows every conversation; set, only the listed ones", () => {
    const allowed = (allowlist: string | undefined) => {
      const { channelAllowlist } = loadConfig({ ...env, SLACK_CHANNEL_ALLOWLIST: allowlist })
      return ["C0SYNTH01", "G0SYNTH01", "D0SYNTH01", "C0SYNTH02"].filter((id) => channelAllowlist.allows(id))
    }
    expect({
      unset: allowed(undefined),
      empty: allowed(""),
      blank: allowed("  "),
      listed: allowed(" C0SYNTH01, G0SYNTH01 ,D0SYNTH01,C0SYNTH01,"),
    }).toEqual({
      unset: ["C0SYNTH01", "G0SYNTH01", "D0SYNTH01", "C0SYNTH02"],
      empty: ["C0SYNTH01", "G0SYNTH01", "D0SYNTH01", "C0SYNTH02"],
      blank: ["C0SYNTH01", "G0SYNTH01", "D0SYNTH01", "C0SYNTH02"],
      listed: ["C0SYNTH01", "G0SYNTH01", "D0SYNTH01"],
    })
  })

  test("SLACK_CHANNEL_ALLOWLIST refuses anything but conversation ids, naming the bad entries", () => {
    const load = (allowlist: string) => () => loadConfig({ ...env, SLACK_CHANNEL_ALLOWLIST: allowlist })
    expect(load("C0SYNTH01, general, U0SYNTHA1")).toThrow(
      "SLACK_CHANNEL_ALLOWLIST: must be comma-separated Slack conversation ids (C…, G… or D…); not general, U0SYNTHA1"
    )
    expect(load("c0synth01")).toThrow("SLACK_CHANNEL_ALLOWLIST: must be comma-separated Slack conversation ids")
    expect(load(" , ")).toThrow("SLACK_CHANNEL_ALLOWLIST: must be comma-separated Slack conversation ids")
  })
})
