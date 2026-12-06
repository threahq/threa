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
