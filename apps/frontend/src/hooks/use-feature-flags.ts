import { useMemo } from "react"
import {
  coerceLayers,
  defaultFeatureFlagValue,
  flagAllowsScope,
  isFeatureFlagValue,
  resolveFeatureFlags,
  type FeatureFlagKey,
  type FeatureFlagLayers,
  type FeatureFlags,
  type FeatureFlagScope,
  type FeatureFlagValue,
} from "@threahq/types"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { workspaceHydrationFallback } from "@/sync/bootstrap-contract"
import { useWorkspaceMetadata } from "@/stores/workspace-store"

function useFeatureFlagLayers(workspaceId: string): FeatureFlagLayers | null {
  const cached = useCachedWorkspaceBootstrap(
    workspaceId,
    workspaceHydrationFallback(["featureFlags"], (bootstrap) => ({ layers: bootstrap.featureFlags ?? null }))
  )
  const persistedLayers = useWorkspaceMetadata(workspaceId)?.featureFlags ?? null
  const layers = cached ? cached.layers : persistedLayers
  return useMemo(() => coerceLayers(layers), [layers])
}

function useResolvedFeatureFlags(workspaceId: string): FeatureFlags | null {
  const layers = useFeatureFlagLayers(workspaceId)
  return useMemo(() => (layers ? resolveFeatureFlags(layers) : null), [layers])
}

export function useFeatureFlagWhenKnown<K extends FeatureFlagKey>(
  workspaceId: string,
  key: K
): FeatureFlagValue<K> | null {
  const flags = useResolvedFeatureFlags(workspaceId)
  return flags?.[key] ?? null
}

export function useFeatureFlag<K extends FeatureFlagKey>(workspaceId: string, key: K): FeatureFlagValue<K> {
  return useFeatureFlagWhenKnown(workspaceId, key) ?? defaultFeatureFlagValue(key)
}

export interface OverriddenFeatureFlag {
  key: FeatureFlagKey
  value: FeatureFlagValue
  defaultValue: FeatureFlagValue
  scope: FeatureFlagScope
}

export function useOverriddenFeatureFlags(workspaceId: string): OverriddenFeatureFlag[] {
  const layers = useFeatureFlagLayers(workspaceId)
  return useMemo(() => listOverriddenFlags(layers), [layers])
}

function listOverriddenFlags(layers: FeatureFlagLayers | null): OverriddenFeatureFlag[] {
  if (!layers) return []
  const flags = resolveFeatureFlags(layers)
  return (Object.keys(flags) as FeatureFlagKey[]).flatMap((key) => {
    const value = flags[key]
    const defaultValue = defaultFeatureFlagValue(key)
    if (value === defaultValue) return []
    return [{ key, value, defaultValue, scope: winningScope(key, layers) }]
  })
}

function winningScope(key: FeatureFlagKey, layers: FeatureFlagLayers): FeatureFlagScope {
  return layerContributes(key, "user", layers.user) ? "user" : "workspace"
}

function layerContributes(key: FeatureFlagKey, scope: FeatureFlagScope, overrides: Record<string, string>): boolean {
  const value = overrides[key]
  return value !== undefined && flagAllowsScope(key, scope) && isFeatureFlagValue(key, value)
}
