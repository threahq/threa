export const FEATURE_FLAG_SCOPES = ["workspace", "user"] as const

export type FeatureFlagScope = (typeof FEATURE_FLAG_SCOPES)[number]

export interface FeatureFlagDefinition {
  readonly values: readonly [string, ...string[]]
  readonly scopes: readonly [FeatureFlagScope, ...FeatureFlagScope[]]
  readonly default: string
}

export type FeatureFlagRegistry = Record<string, FeatureFlagDefinition>

export function defineFlag<
  const V extends readonly [string, ...string[]],
  const S extends readonly [FeatureFlagScope, ...FeatureFlagScope[]],
>(def: { values: V; scopes: S; default: V[number] }): { values: V; scopes: S; default: V[number] } {
  return def
}

const FEATURE_FLAGS = {
  batchedLiveWrites: defineFlag({ values: ["off", "on"], scopes: ["workspace", "user"], default: "on" }),
  idbRelaxedDurability: defineFlag({ values: ["off", "on"], scopes: ["workspace", "user"], default: "on" }),
  sqliteStorage: defineFlag({
    values: ["off", "shadow", "read-only", "read-write"],
    scopes: ["user"],
    default: "off",
  }),
  callsP2p: defineFlag({ values: ["off", "on"], scopes: ["workspace"], default: "off" }),
  searchQueryLog: defineFlag({ values: ["off", "on"], scopes: ["workspace", "user"], default: "off" }),
  streamConnections: defineFlag({ values: ["off", "on"], scopes: ["workspace"], default: "off" }),
  lockedModels: defineFlag({ values: ["off", "on"], scopes: ["workspace"], default: "off" }),
} as const satisfies FeatureFlagRegistry

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS

export type FeatureFlagValue<K extends FeatureFlagKey = FeatureFlagKey> = (typeof FEATURE_FLAGS)[K]["values"][number]

export type FeatureFlags = { [K in FeatureFlagKey]: FeatureFlagValue<K> }

export interface FeatureFlagLayers {
  workspace: Record<string, string>
  user: Record<string, string>
}

export const FEATURE_FLAG_COPY: { [K in FeatureFlagKey]: { label: string; description: string } } = {
  batchedLiveWrites: {
    label: "Batched background updates",
    description: "Saves updates from streams you're not viewing together.",
  },
  idbRelaxedDurability: {
    label: "Faster local cache",
    description: "Cached data saves without waiting for the disk. Drafts and unsent messages still wait.",
  },
  sqliteStorage: { label: "SQLite storage", description: "Keeps this device's data in SQLite." },
  callsP2p: { label: "Direct calls", description: "Calls connect straight between people when they can." },
  searchQueryLog: {
    label: "Search logging",
    description: "Keeps your searches and what you opened, to improve search.",
  },
  streamConnections: { label: "Threa Connect", description: "Share channels with other workspaces." },
  lockedModels: { label: "Locked models", description: "Unlocks the models reserved for higher plans." },
}

export const FEATURE_FLAG_VALUE_LABELS: Record<FeatureFlagValue, string> = {
  off: "Off",
  on: "On",
  shadow: "Shadow copy",
  "read-only": "Reads from SQLite",
  "read-write": "Reads and writes SQLite",
}

export const FEATURE_FLAG_KEYS = Object.keys(FEATURE_FLAGS) as FeatureFlagKey[]

export const FEATURE_FLAG_DEFINITIONS: FeatureFlagRegistry = FEATURE_FLAGS

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return Object.hasOwn(FEATURE_FLAG_DEFINITIONS, value)
}

export function isFeatureFlagValue(key: FeatureFlagKey, value: string): boolean {
  return Object.hasOwn(FEATURE_FLAG_DEFINITIONS, key) && FEATURE_FLAG_DEFINITIONS[key].values.includes(value)
}

export function flagAllowsScope(key: FeatureFlagKey, scope: FeatureFlagScope): boolean {
  return registryAllowsScope(FEATURE_FLAG_DEFINITIONS, key, scope)
}

export function defaultFeatureFlagValue<K extends FeatureFlagKey>(key: K): FeatureFlagValue<K> {
  return FEATURE_FLAG_DEFINITIONS[key].default as FeatureFlagValue<K>
}

export function defaultFeatureFlags(): FeatureFlags {
  return Object.fromEntries(FEATURE_FLAG_KEYS.map((key) => [key, defaultFeatureFlagValue(key)])) as FeatureFlags
}

export function resolveFeatureFlags(layers: FeatureFlagLayers): FeatureFlags {
  return resolveAgainstRegistry(FEATURE_FLAG_DEFINITIONS, layers) as FeatureFlags
}

export function coerceLayers(layers: FeatureFlagLayers | null): FeatureFlagLayers | null {
  if (!layers) return null
  if (isLayerRecord(layers.workspace) && isLayerRecord(layers.user)) return layers
  return {
    workspace: isLayerRecord(layers.workspace) ? layers.workspace : {},
    user: isLayerRecord(layers.user) ? layers.user : {},
  }
}

function isLayerRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  return Object.values(value).every((entry) => typeof entry === "string")
}

export function registryAllowsScope(registry: FeatureFlagRegistry, key: string, scope: FeatureFlagScope): boolean {
  return Object.hasOwn(registry, key) && registry[key].scopes.includes(scope)
}

export function resolveAgainstRegistry(
  registry: FeatureFlagRegistry,
  layers: FeatureFlagLayers
): Record<string, string> {
  const flags: Record<string, string> = {}
  for (const [key, definition] of Object.entries(registry)) {
    flags[key] = definition.default
  }
  applyLayer(registry, flags, "workspace", layers.workspace)
  applyLayer(registry, flags, "user", layers.user)
  return flags
}

function applyLayer(
  registry: FeatureFlagRegistry,
  flags: Record<string, string>,
  scope: FeatureFlagScope,
  overrides: Record<string, string>
): void {
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(registry, key)) continue
    const definition = registry[key]
    if (!definition.scopes.includes(scope)) continue
    if (!definition.values.includes(value)) continue
    flags[key] = value
  }
}
