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
    const invalid = entries.filter((entry) => !/^[CG][A-Z0-9]+$/.test(entry))
    if (entries.length === 0 || invalid.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: `must be comma-separated Slack channel ids (C… or G…)${invalid.length > 0 ? `; not ${invalid.join(", ")}` : ""}`,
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

const envFields = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3031),
  BRIDGE_PUBLIC_URL: origin,
  SLACK_TENANT_ID: z
    .string()
    .regex(/^[ET][A-Z0-9]+$/, "must be a Slack enterprise id (E…) or, without Enterprise Grid, a team id (T…)"),
  SLACK_CLIENT_ID: z.string().min(1),
  SLACK_CLIENT_SECRET: z.string().min(1),
  SLACK_SIGNING_SECRET: z.string().min(1).optional(),
  SLACK_APP_TOKEN: z
    .string()
    .regex(/^xapp-/, "must be an app-level token (xapp-…) with connections:write")
    .optional(),
  SLACK_TOKEN_SECRET: z.string().min(32, "must be at least 32 characters"),
  MEMORY_BASE_URL: origin,
  MEMORY_INTEGRATION_KEY: z.string().regex(/^mem_ik_/, "must be a memory integration key (mem_ik_…)"),
  MEMORY_PUBLIC_URL: origin.optional(),
  SLACK_CHANNEL_ALLOWLIST: channelAllowlist,
})

const envSchema = envFields.refine(
  (env) => env.SLACK_SIGNING_SECRET !== undefined || env.SLACK_APP_TOKEN !== undefined,
  {
    path: ["SLACK_SIGNING_SECRET"],
    message: "required unless SLACK_APP_TOKEN is set",
    // Runs alongside other variables' issues, so one boot names every missing variable.
    when: (payload) =>
      !payload.issues.some((issue) => ["SLACK_SIGNING_SECRET", "SLACK_APP_TOKEN"].includes(String(issue.path?.[0]))),
  }
)

function parseEnv<T extends z.ZodType>(schema: T, env: Record<string, string | undefined>): z.output<T> {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`Invalid bridge environment: ${issues}`)
  }
  return parsed.data
}

export interface SlackAppConfig {
  /** The one Slack tenant this bridge serves: the enterprise id under Enterprise Grid, else the team id. */
  tenantId: string
  clientId: string
  clientSecret: string
  /** Null in Socket Mode without a signing secret: `POST /slack/events` is then not served. */
  signingSecret: string | null
  /** The app-level token (`xapp-…`); set, events arrive over a Socket Mode connection. */
  appToken: string | null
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
  const values = parseEnv(envSchema, env)
  return {
    databaseUrl: values.DATABASE_URL,
    port: values.PORT,
    publicUrl: values.BRIDGE_PUBLIC_URL,
    slack: {
      tenantId: values.SLACK_TENANT_ID,
      clientId: values.SLACK_CLIENT_ID,
      clientSecret: values.SLACK_CLIENT_SECRET,
      signingSecret: values.SLACK_SIGNING_SECRET ?? null,
      appToken: values.SLACK_APP_TOKEN ?? null,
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

/** What `install:token` needs: the database, the tenant it refuses others than, and the key it seals tokens with. */
export function loadInstallTokenConfig(env: Record<string, string | undefined>): {
  databaseUrl: string
  tenantId: string
  tokenSecret: string
} {
  const values = parseEnv(envFields.pick({ DATABASE_URL: true, SLACK_TENANT_ID: true, SLACK_TOKEN_SECRET: true }), env)
  return { databaseUrl: values.DATABASE_URL, tenantId: values.SLACK_TENANT_ID, tokenSecret: values.SLACK_TOKEN_SECRET }
}

/** What `preview` needs: only the allowlist. */
export function loadPreviewConfig(env: Record<string, string | undefined>): { channelAllowlist: ChannelAllowlist } {
  const values = parseEnv(envFields.pick({ SLACK_CHANNEL_ALLOWLIST: true }), env)
  return { channelAllowlist: values.SLACK_CHANNEL_ALLOWLIST }
}
