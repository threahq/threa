import type { ConfigResolver, ComponentConfig } from "@threahq/agent-runtime"
import type { AnyComponentConfig } from "../../src/lib/ai/config-resolver"
import type { ComponentOverrides } from "./config-types"

export interface EvalConfigResolverOptions {
  base: ConfigResolver

  overrides?: Partial<Record<string, Partial<ComponentConfig>>>
}

export function convertYamlOverrides(
  componentOverrides?: ComponentOverrides
): Partial<Record<string, Partial<ComponentConfig>>> {
  if (!componentOverrides) {
    return {}
  }

  const result: Partial<Record<string, Partial<ComponentConfig>>> = {}

  for (const [path, yamlConfig] of Object.entries(componentOverrides)) {
    if (!yamlConfig) continue

    const config: Partial<ComponentConfig> = {}

    if (yamlConfig.model !== undefined) {
      config.modelId = yamlConfig.model
    }

    if (yamlConfig.temperature !== undefined) {
      config.temperature = yamlConfig.temperature
    }

    if (yamlConfig.prompt !== undefined) {
      config.systemPrompt = yamlConfig.prompt
    }

    if (Object.keys(config).length > 0) {
      result[path] = config
    }
  }

  return result
}

export function createEvalConfigResolver(options: EvalConfigResolverOptions): ConfigResolver {
  const { base, overrides = {} } = options

  return {
    async resolve<T extends AnyComponentConfig = ComponentConfig>(path: string): Promise<T> {
      const baseConfig = await base.resolve<T>(path)

      const override = overrides[path]

      if (!override) {
        return baseConfig
      }

      return { ...baseConfig, ...override } as T
    },
  }
}

export function createEvalConfigResolverFromYaml(
  base: ConfigResolver,
  componentOverrides?: ComponentOverrides
): ConfigResolver {
  return createEvalConfigResolver({
    base,
    overrides: convertYamlOverrides(componentOverrides),
  })
}
