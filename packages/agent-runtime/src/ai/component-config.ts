/**
 * Base config shape shared by all AI components. The index signature allows
 * components to add custom properties while keeping core fields type-safe.
 */
export interface ComponentConfig {
  /** Model ID in provider:modelPath format */
  modelId: string
  /** Temperature for generation (0.0 to 2.0) */
  temperature?: number
  /** System prompt (optional, some components build dynamically) */
  systemPrompt?: string
  [key: string]: unknown
}

/**
 * Unified AI component configuration. Production uses a static resolver;
 * evals swap in one with programmatic overrides. Async to support future
 * DB/remote config sources.
 */
export interface ConfigResolver {
  /**
   * Resolve config for a component path.
   * @throws Error if path is unknown (fail loudly, no silent defaults; INV-11)
   */
  resolve<T extends Partial<ComponentConfig> = ComponentConfig>(path: string): Promise<T>
}

export interface StaticConfigResolverOptions {
  defaults: ReadonlyMap<string, Partial<ComponentConfig>>
  /** Overrides per component path, merged onto defaults (overrides win). */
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
