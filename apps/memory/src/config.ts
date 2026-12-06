import { z } from "zod"
import { MEMORY_COMPONENT_PATHS } from "@threahq/memory"

const componentOverrideSchema = z.strictObject({
  modelId: z.string().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
})

const modelOverridesSchema = z.partialRecord(
  z.enum(Object.values(MEMORY_COMPONENT_PATHS) as [string, ...string[]]),
  componentOverrideSchema
)

export type ModelOverrides = z.infer<typeof modelOverridesSchema>

const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    PORT: z.coerce.number().int().positive().default(3030),
    USE_STUB_AI: z.enum(["true", "false"]).default("false"),
    OPENROUTER_API_KEY: z.string().min(1).optional(),
    ANTHROPIC_API_KEY: z.string().min(1).optional(),
    SUBQ_API_KEY: z.string().min(1).optional(),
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
  })
  .refine((env) => env.USE_STUB_AI === "true" || env.OPENROUTER_API_KEY, {
    message: "required unless USE_STUB_AI=true",
    path: ["OPENROUTER_API_KEY"],
  })

export type MemoryAIConfig =
  | { useStubAI: true }
  | {
      useStubAI: false
      openrouterApiKey: string
      anthropicApiKey?: string
      subqApiKey?: string
      modelOverrides: ModelOverrides
      /** Per workspace per UTC day; null means no cap. */
      dailyBudgetMicroUsd: number | null
    }

export interface MemoryServiceConfig {
  databaseUrl: string
  port: number
  ai: MemoryAIConfig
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
            openrouterApiKey: values.OPENROUTER_API_KEY!,
            anthropicApiKey: values.ANTHROPIC_API_KEY,
            subqApiKey: values.SUBQ_API_KEY,
            modelOverrides: values.MEMORY_MODEL_OVERRIDES,
            dailyBudgetMicroUsd:
              values.MEMORY_AI_DAILY_BUDGET_USD === undefined
                ? null
                : Math.round(values.MEMORY_AI_DAILY_BUDGET_USD * 1_000_000),
          },
  }
}
