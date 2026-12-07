import { z } from "zod"
import { ChannelAllowlist } from "./slack/allowlist"

const channelAllowlist = z
  .string()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value.trim() === "") return new ChannelAllowlist(null)
    const entries = value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "")
    const invalid = entries.filter((entry) => !/^[CGD][A-Z0-9]+$/.test(entry))
    if (entries.length === 0 || invalid.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: `must be comma-separated Slack conversation ids (C…, G… or D…)${invalid.length > 0 ? `; not ${invalid.join(", ")}` : ""}`,
      })
      return z.NEVER
    }
    return new ChannelAllowlist(new Set(entries))
  })

const origin = z.url({ protocol: /^https?$/ }).transform((value, ctx) => {
  const url = new URL(value)
  if (url.pathname !== "/" || url.search || url.hash) {
    ctx.addIssue({ code: "custom", message: "must be an origin with no path, such as https://bridge.example.com" })
    return z.NEVER
  }
  return url.origin
})

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3031),
  BRIDGE_PUBLIC_URL: origin,
  SLACK_TENANT_ID: z
    .string()
    .regex(/^[ET][A-Z0-9]+$/, "must be a Slack enterprise id (E…) or, without Enterprise Grid, a team id (T…)"),
  SLACK_CLIENT_ID: z.string().min(1),
  SLACK_CLIENT_SECRET: z.string().min(1),
  SLACK_SIGNING_SECRET: z.string().min(1),
  SLACK_TOKEN_SECRET: z.string().min(32, "must be at least 32 characters"),
  MEMORY_BASE_URL: origin,
  MEMORY_INTEGRATION_KEY: z.string().regex(/^mem_ik_/, "must be a memory integration key (mem_ik_…)"),
  MEMORY_PUBLIC_URL: origin.optional(),
  SLACK_CHANNEL_ALLOWLIST: channelAllowlist,
})

export interface SlackAppConfig {
  /** The one Slack tenant this bridge serves: the enterprise id under Enterprise Grid, else the team id. */
  tenantId: string
  clientId: string
  clientSecret: string
  signingSecret: string
  /** Seals stored user tokens. */
  tokenSecret: string
}

export interface BridgeConfig {
  databaseUrl: string
  port: number
  /** This service's public origin, where Slack sends events and OAuth redirects. */
  publicUrl: string
  slack: SlackAppConfig
  channelAllowlist: ChannelAllowlist
  /** `publicUrl` is null when `memory connect` sign-in through this bridge is off. */
  memory: { baseUrl: string; integrationKey: string; publicUrl: string | null }
}

export function loadConfig(env: Record<string, string | undefined>): BridgeConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`Invalid bridge environment: ${issues}`)
  }
  const values = parsed.data
  return {
    databaseUrl: values.DATABASE_URL,
    port: values.PORT,
    publicUrl: values.BRIDGE_PUBLIC_URL,
    slack: {
      tenantId: values.SLACK_TENANT_ID,
      clientId: values.SLACK_CLIENT_ID,
      clientSecret: values.SLACK_CLIENT_SECRET,
      signingSecret: values.SLACK_SIGNING_SECRET,
      tokenSecret: values.SLACK_TOKEN_SECRET,
    },
    channelAllowlist: values.SLACK_CHANNEL_ALLOWLIST,
    memory: {
      baseUrl: values.MEMORY_BASE_URL,
      integrationKey: values.MEMORY_INTEGRATION_KEY,
      publicUrl: values.MEMORY_PUBLIC_URL ?? null,
    },
  }
}
