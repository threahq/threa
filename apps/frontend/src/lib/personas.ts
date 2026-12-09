import type { PersonaKind, PersonaListItem, PersonaManagedBy } from "@threahq/types"
import type { CachedPersona } from "@/db"

export function personaKindFromManagedBy(managedBy: PersonaManagedBy): PersonaKind {
  if (managedBy === "system") return "builtin"
  if (managedBy === "user") return "personal"
  return "custom"
}

function managedByFromKind(kind: PersonaKind): CachedPersona["managedBy"] {
  if (kind === "custom") return "workspace"
  if (kind === "personal") return "user"
  return "system"
}

export function cachedPersonaFromListItem(item: PersonaListItem, workspaceId: string): CachedPersona {
  const nowIso = new Date().toISOString()
  return {
    id: item.id,
    workspaceId,
    slug: item.slug,
    name: item.name,
    description: item.description,
    avatarEmoji: item.avatarEmoji,
    avatarUrl: item.avatarUrl,
    systemPrompt: null,
    model: item.model,
    temperature: null,
    maxTokens: null,
    enabledTools: null,
    managedBy: managedByFromKind(item.kind),
    ownerUserId: item.ownerUserId ?? null,
    status: item.status,
    createdAt: nowIso,
    updatedAt: nowIso,
    _cachedAt: Date.now(),
  }
}
