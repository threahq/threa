import { ARIADNE_PERSONA_SLUG } from "@threahq/types"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { usePreferencesOptional } from "@/contexts"
import { useCompanionRoster } from "@/hooks/use-companion-roster"
import type { CompanionPersona } from "@/components/stream-settings/companion-agent-select"

export interface DefaultCompanionResolution {
  effectiveDefault: CompanionPersona | undefined
  workspaceDefault: CompanionPersona | undefined
  personalDefault: CompanionPersona | undefined
}

export function useDefaultCompanionPersona(workspaceId: string): DefaultCompanionResolution {
  const userDefaultId = usePreferencesOptional()?.preferences?.defaultCompanionPersonaId ?? null
  const workspaceDefaultId = useWorkspaceDefaultCompanionPersonaId(workspaceId)
  const personas = useCompanionRoster(workspaceId)
  return resolveDefaultCompanionPersona(personas, userDefaultId, workspaceDefaultId)
}

export function resolveDefaultCompanionPersona(
  personas: CompanionPersona[] | undefined,
  userDefaultId: string | null,
  workspaceDefaultId: string | null
): DefaultCompanionResolution {
  const ariadne = personas?.find((p) => p.slug === ARIADNE_PERSONA_SLUG)
  const workspacePersona = workspaceDefaultId ? personas?.find((p) => p.id === workspaceDefaultId) : undefined
  const workspaceDefault = workspacePersona ?? ariadne
  const userPersona = userDefaultId ? personas?.find((p) => p.id === userDefaultId) : undefined
  const effectiveDefault = userPersona ?? workspaceDefault
  return { effectiveDefault, workspaceDefault, personalDefault: userPersona }
}

function useWorkspaceDefaultCompanionPersonaId(workspaceId: string): string | null {
  const data = useCachedWorkspaceBootstrap(
    workspaceId,
    (bootstrap) => bootstrap.workspaceSettings?.defaultCompanionPersonaId ?? null
  )
  return data ?? null
}
