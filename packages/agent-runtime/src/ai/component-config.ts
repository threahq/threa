export interface ComponentConfig {
  modelId: string
  temperature?: number
  systemPrompt?: string
  [key: string]: unknown
}

export interface ConfigResolver {
  resolve<T extends Partial<ComponentConfig> = ComponentConfig>(path: string): Promise<T>
}

export interface StaticConfigResolverOptions {
  defaults: ReadonlyMap<string, Partial<ComponentConfig>>
  overrides?: Partial<Record<string, Partial<ComponentConfig>>>
}

export function createStaticConfigResolver({ defaults, overrides = {} }: StaticConfigResolverOptions): ConfigResolver {
  return {
    async resolve<T extends Partial<ComponentConfig> = ComponentConfig>(path: string): Promise<T> {
      const defaultConfig = defaults.get(path)

      if (!defaultConfig) {
        const knownPaths = Array.from(defaults.keys()).join(", ")
        throw new Error(`Unknown config path: "${path}". Known paths: ${knownPaths}`)
      }

      const override = overrides[path]

      if (!override) {
        return defaultConfig as T
      }

      return { ...defaultConfig, ...override } as T
    },
  }
}
