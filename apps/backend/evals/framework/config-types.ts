import { z } from "zod"

export const componentConfigSchema = z.object({
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  prompt: z.string().optional(),
})

export type ComponentConfig = z.infer<typeof componentConfigSchema>

export const suiteRunConfigSchema = z.object({
  name: z.string(),
  title: z.string(),
  components: z.record(z.string(), componentConfigSchema).optional(),
  cases: z.array(z.string()).optional(),
})

export const evalConfigFileSchema = z.object({
  suites: z.array(suiteRunConfigSchema),
})

export type EvalConfigFile = z.infer<typeof evalConfigFileSchema>

export type ComponentOverrides = Record<string, ComponentConfig>
