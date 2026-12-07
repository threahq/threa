import { z } from "zod"
import { MEMORY_COMPONENT_DEFAULTS, MEMORY_COMPONENT_PATHS } from "@threahq/memory"

const modelIdSchema = z.string().regex(/^[^:]+:.+$/, "must be provider:model, such as anthropic:claude-haiku-5-5")
const modelOverrideSchema = z.strictObject({ modelId: modelIdSchema.optional() })
const modelAndTemperatureOverrideSchema = z.strictObject({
  modelId: modelIdSchema.optional(),
  temperature: z.number().min(0).max(2).optional(),
})

/** A temperature is accepted only on a path whose component reads one; anywhere else it would be ignored. */
const modelOverridesSchema = z.strictObject(
  Object.fromEntries(
    Object.values(MEMORY_COMPONENT_PATHS).map((path) => [
      path,
      (MEMORY_COMPONENT_DEFAULTS.get(path)?.temperature === undefined
        ? modelOverrideSchema
        : modelAndTemperatureOverrideSchema
      ).optional(),
    ])
  )
)

export type ModelOverrides = z.infer<typeof modelOverridesSchema>

/** The variable holding each provider's key, named when a component's model needs one that is unset. */
export const PROVIDER_KEY_ENV: Readonly<Record<string, string>> = {
  openrouter: "OPENROUTER_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  subq: "SUBQ_API_KEY",
  openai: "OPENAI_API_KEY",
  typesafe: "TYPESAFE_API_KEY",
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"])

/** A connect URL carries codes and keys, so it must be https; plain http only on this machine. */
function secureUrl(options: { originOnly: boolean }) {
  return z.string().transform((value, ctx) => {
    let url: URL
    try {
      url = new URL(value)
    } catch {
      ctx.addIssue({ code: "custom", message: "must be a URL" })
      return z.NEVER
    }
    if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
      ctx.addIssue({ code: "custom", message: "must use https (http only for localhost or 127.0.0.1)" })
      return z.NEVER
    }
    if (options.originOnly && (url.pathname !== "/" || url.search || url.hash)) {
      ctx.addIssue({ code: "custom", message: "must be an origin with no path, such as https://memory.example.com" })
      return z.NEVER
    }
    return options.originOnly ? url.origin : url.toString()
  })
}

const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    PORT: z.coerce.number().int().positive().default(3030),
    USE_STUB_AI: z.enum(["true", "false"]).default("false"),
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    SUBQ_API_KEY: z.string().min(1).optional(),
    OPENAI_API_KEY: z.string().min(1).optional(),
    TYPESAFE_API_KEY: z.string().min(1).optional(),
    MEMORY_MODEL_OVERRIDES: z
      .string()
      .optional()
      .transform((value, ctx) => {
        if (value === undefined || value.trim() === "") return {}
        try {
          return JSON.parse(value) as unknown
        } catch {
          ctx.addIssue({ code: "custom", message: "must be a JSON object" })
          return z.NEVER
        }
      })
      .pipe(modelOverridesSchema),
    MEMORY_AI_DAILY_BUDGET_USD: z.coerce.number().positive().optional(),
    MEMORY_PUBLIC_URL: secureUrl({ originOnly: true }).optional(),
    SIGN_IN_URL: secureUrl({ originOnly: false }).optional(),
  })
  .refine((env) => env.SIGN_IN_URL !== undefined || env.MEMORY_PUBLIC_URL === undefined, {
    message: "required when MEMORY_PUBLIC_URL is set (sign-in needs both)",
    path: ["SIGN_IN_URL"],
  })
  .refine((env) => env.MEMORY_PUBLIC_URL !== undefined || env.SIGN_IN_URL === undefined, {
    message: "required when SIGN_IN_URL is set (sign-in needs both)",
    path: ["MEMORY_PUBLIC_URL"],
  })

export type MemoryAIConfig =
  | { useStubAI: true }
  | {
      useStubAI: false
      openrouterApiKey?: string
      anthropicApiKey?: string
      subqApiKey?: string
      openaiApiKey?: string
      typesafeApiKey?: string
      modelOverrides: ModelOverrides
      /** Per workspace per UTC day; null means no cap. */
      dailyBudgetMicroUsd: number | null
    }

export interface ConnectConfig {
  /** This service's public origin: where `memory connect` sends the browser, and the token response's `base_url`. */
  publicUrl: string
  /** The identity integration's sign-in page; the confirm page sends the browser there with `?link=` appended. */
  signInUrl: string
}

export interface MemoryServiceConfig {
  databaseUrl: string
  port: number
  ai: MemoryAIConfig
  /** Null when sign-in is not configured: the connect routes answer 404. */
  connect: ConnectConfig | null
}

export function loadConfig(env: Record<string, string | undefined>): MemoryServiceConfig {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
    throw new Error(`Invalid memory service environment: ${issues}`)
  }
  const values = parsed.data
  return {
    databaseUrl: values.DATABASE_URL,
    port: values.PORT,
    ai:
      values.USE_STUB_AI === "true"
        ? { useStubAI: true }
        : {
            useStubAI: false,
            openrouterApiKey: values.OPENROUTER_API_KEY,
            anthropicApiKey: values.ANTHROPIC_API_KEY,
            subqApiKey: values.SUBQ_API_KEY,
            openaiApiKey: values.OPENAI_API_KEY,
            typesafeApiKey: values.TYPESAFE_API_KEY,
            modelOverrides: values.MEMORY_MODEL_OVERRIDES,
            dailyBudgetMicroUsd:
              values.MEMORY_AI_DAILY_BUDGET_USD === undefined
                ? null
                : Math.round(values.MEMORY_AI_DAILY_BUDGET_USD * 1_000_000),
          },
    connect:
      values.MEMORY_PUBLIC_URL !== undefined && values.SIGN_IN_URL !== undefined
        ? { publicUrl: values.MEMORY_PUBLIC_URL, signInUrl: values.SIGN_IN_URL }
        : null,
  }
}
