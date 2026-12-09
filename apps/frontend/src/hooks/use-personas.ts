import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import type {
  PersonaAttachmentItem,
  PersonaConfigPatch,
  PersonaConfigResponse,
  PersonaCustomConfig,
  PersonaKind,
  PersonaListItem,
  WorkspaceBootstrap,
} from "@threahq/types"
import { personasApi } from "@/api"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { cachedPersonaFromListItem } from "@/lib/personas"
import { upsertWorkspacePersonaCache } from "@/stores/workspace-store"

function upsertBootstrapPersona(queryClient: QueryClient, workspaceId: string, item: PersonaListItem): void {
  const { id, slug, name, description, avatarEmoji, avatarUrl, model, status } = item
  const patch = { slug, name, description, avatarEmoji, avatarUrl, model, status }
  queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (prev) => {
    if (!prev) return prev
    const personas = prev.personas ?? []
    if (personas.some((persona) => persona.id === id)) {
      return { ...prev, personas: personas.map((persona) => (persona.id === id ? { ...persona, ...patch } : persona)) }
    }
    return { ...prev, personas: [...personas, cachedPersonaFromListItem(item, workspaceId)] }
  })
}

export const personaKeys = {
  all: ["personas"] as const,
  list: (workspaceId: string) => [...personaKeys.all, "list", workspaceId] as const,
  archived: (workspaceId: string) => [...personaKeys.all, "archived", workspaceId] as const,
  config: (workspaceId: string, personaId: string) => [...personaKeys.all, "config", workspaceId, personaId] as const,
  revisions: (workspaceId: string, personaId: string) =>
    [...personaKeys.all, "revisions", workspaceId, personaId] as const,
}

function applyCommittedOverride(
  queryClient: QueryClient,
  workspaceId: string,
  personaId: string,
  committed: { patch: PersonaConfigPatch; updatedAt: string | null; persona: PersonaListItem }
) {
  queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
    old
      ? {
          ...old,
          overridePatch: committed.patch,
          overrideUpdatedAt: committed.updatedAt,
          resolved: { ...old.defaults!, ...committed.patch },
          draft: null,
        }
      : old
  )
  queryClient.setQueryData<PersonaListItem[]>(personaKeys.list(workspaceId), (old) =>
    old?.map((persona) => (persona.id === personaId ? committed.persona : persona))
  )
  void queryClient.invalidateQueries({ queryKey: personaKeys.revisions(workspaceId, personaId) })
}

function applyCommittedCustom(
  queryClient: QueryClient,
  workspaceId: string,
  personaId: string,
  committed: { config: PersonaCustomConfig; updatedAt: string | null; persona: PersonaListItem }
) {
  queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
    old
      ? {
          ...old,
          overridePatch: null,
          overrideUpdatedAt: committed.updatedAt,
          resolved: { ...old.resolved, ...committed.config },
          draft: null,
        }
      : old
  )
  queryClient.setQueryData<PersonaListItem[]>(personaKeys.list(workspaceId), (old) =>
    old?.map((persona) => (persona.id === personaId ? committed.persona : persona))
  )
  void queryClient.invalidateQueries({ queryKey: personaKeys.revisions(workspaceId, personaId) })
}

function applyCustomAvatar(
  queryClient: QueryClient,
  workspaceId: string,
  personaId: string,
  persona: PersonaListItem,
  updatedAt: string
) {
  queryClient.setQueryData<PersonaListItem[]>(personaKeys.list(workspaceId), (old) =>
    old?.map((p) => (p.id === personaId ? persona : p))
  )
  queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
    old ? { ...old, overrideUpdatedAt: updatedAt, resolved: { ...old.resolved, avatarUrl: persona.avatarUrl } } : old
  )
}

function upsertIntoList(queryClient: QueryClient, key: readonly unknown[], persona: PersonaListItem) {
  queryClient.setQueryData<PersonaListItem[]>(key, (old) => {
    const base = old ?? []
    if (base.some((p) => p.id === persona.id)) return base.map((p) => (p.id === persona.id ? persona : p))
    return [...base, persona]
  })
}

function removeFromList(queryClient: QueryClient, key: readonly unknown[], personaId: string) {
  queryClient.setQueryData<PersonaListItem[]>(key, (old) => old?.filter((p) => p.id !== personaId))
}

export function usePersonas(workspaceId: string, opts?: { enabled?: boolean }) {
  return useQuery({
    queryKey: personaKeys.list(workspaceId),
    queryFn: () => personasApi.list(workspaceId),
    enabled: !!workspaceId && (opts?.enabled ?? true),
    staleTime: 30_000,
  })
}

export function usePersonaConfig(workspaceId: string, personaId: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: personaKeys.config(workspaceId, personaId),
    queryFn: () => personasApi.getConfig(workspaceId, personaId),
    enabled: !!workspaceId && !!personaId && (options?.enabled ?? true),
    staleTime: 30_000,
    refetchInterval: (query) =>
      query.state.data?.attachments.some((a) => a.processingStatus === "processing") ? 3_000 : false,
  })
}

export function useRevisions(workspaceId: string, personaId: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: personaKeys.revisions(workspaceId, personaId),
    queryFn: () => personasApi.listRevisions(workspaceId, personaId),
    enabled: !!workspaceId && !!personaId && (options?.enabled ?? true),
    staleTime: 30_000,
  })
}

export function useRestoreRevision(workspaceId: string, personaId: string, kind: PersonaKind) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (input: { revisionId: string; patch: PersonaConfigPatch; expectedUpdatedAt: string | null }) =>
      personasApi.restoreRevision(workspaceId, personaId, input.revisionId, {
        expectedUpdatedAt: input.expectedUpdatedAt,
      }),
    showResult: (result, input) => {
      if (kind === "custom") {
        applyCommittedCustom(queryClient, workspaceId, personaId, {
          config: input.patch as PersonaCustomConfig,
          updatedAt: result.updatedAt,
          persona: result.persona,
        })
        return
      }
      applyCommittedOverride(queryClient, workspaceId, personaId, {
        patch: input.patch,
        updatedAt: result.updatedAt,
        persona: result.persona,
      })
    },
  })
}

export function useSavePersonaDraft(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (patch: PersonaConfigPatch) => personasApi.putDraft(workspaceId, personaId, patch),
    showResult: (draft) => {
      queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
        old ? { ...old, draft } : old
      )
    },
  })
}

export function useUpdatePersonaOverride(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (input: { patch: PersonaConfigPatch; expectedUpdatedAt: string | null }) =>
      personasApi.putOverride(workspaceId, personaId, input),
    showResult: (result, input) => {
      applyCommittedOverride(queryClient, workspaceId, personaId, {
        patch: input.patch,
        updatedAt: result.updatedAt,
        persona: result.persona,
      })
    },
  })
}

export function useCreateTestStream(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: () => personasApi.createTestStream(workspaceId, personaId),
    showResult: ({ streamId }) => {
      queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
        old
          ? {
              ...old,
              draft: old.draft
                ? { ...old.draft, testStreamId: streamId }
                : { patch: {}, testStreamId: streamId, updatedAt: new Date().toISOString() },
            }
          : old
      )
    },
  })
}

export function useDiscardPersonaDraft(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: () => personasApi.deleteDraft(workspaceId, personaId),
    showResult: () => {
      queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
        old ? { ...old, draft: null } : old
      )
    },
  })
}

export function useForkPersona(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (input: { sourcePersonaId: string | null; name: string; scope?: "workspace" | "personal" }) =>
      personasApi.fork(workspaceId, input),
    showResult: (persona, input) => {
      if (input.scope === "personal") {
        upsertWorkspacePersonaCache(workspaceId, cachedPersonaFromListItem(persona, workspaceId))
        upsertBootstrapPersona(queryClient, workspaceId, persona)
        return
      }
      upsertIntoList(queryClient, personaKeys.list(workspaceId), persona)
    },
  })
}

export function useUpdatePersonaCustom(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (input: { config: PersonaCustomConfig; expectedUpdatedAt: string | null }) =>
      personasApi.updateCustom(workspaceId, personaId, input),
    showResult: (result, input) => {
      applyCommittedCustom(queryClient, workspaceId, personaId, {
        config: input.config,
        updatedAt: result.updatedAt,
        persona: result.persona,
      })
    },
  })
}

export function useArchivePersona(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (personaId: string) => personasApi.archive(workspaceId, personaId),
    showResult: (persona) => {
      removeFromList(queryClient, personaKeys.list(workspaceId), persona.id)
      upsertIntoList(queryClient, personaKeys.archived(workspaceId), persona)
      if (persona.kind === "personal") {
        upsertWorkspacePersonaCache(workspaceId, cachedPersonaFromListItem(persona, workspaceId))
        upsertBootstrapPersona(queryClient, workspaceId, persona)
      }
    },
  })
}

export function useUnarchivePersona(workspaceId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (personaId: string) => personasApi.unarchive(workspaceId, personaId),
    showResult: (persona) => {
      removeFromList(queryClient, personaKeys.archived(workspaceId), persona.id)
      if (persona.kind === "personal") {
        upsertWorkspacePersonaCache(workspaceId, cachedPersonaFromListItem(persona, workspaceId))
        upsertBootstrapPersona(queryClient, workspaceId, persona)
        return
      }
      upsertIntoList(queryClient, personaKeys.list(workspaceId), persona)
    },
  })
}

export function useArchivedPersonas(workspaceId: string) {
  return useQuery({
    queryKey: personaKeys.archived(workspaceId),
    queryFn: () => personasApi.listArchived(workspaceId),
    enabled: !!workspaceId,
  })
}

export function useUploadPersonaAvatar(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (file: File) => personasApi.uploadAvatar(workspaceId, personaId, file),
    showResult: ({ persona, updatedAt }) => applyCustomAvatar(queryClient, workspaceId, personaId, persona, updatedAt),
  })
}

export function useRemovePersonaAvatar(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: () => personasApi.removeAvatar(workspaceId, personaId),
    showResult: ({ persona, updatedAt }) => applyCustomAvatar(queryClient, workspaceId, personaId, persona, updatedAt),
  })
}

function appendPersonaAttachment(
  queryClient: QueryClient,
  workspaceId: string,
  personaId: string,
  attachment: PersonaAttachmentItem
) {
  queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
    old ? { ...old, attachments: [...old.attachments, attachment] } : old
  )
  void queryClient.invalidateQueries({ queryKey: personaKeys.config(workspaceId, personaId) })
}

export function useBindPersonaAttachment(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (attachmentId: string) => personasApi.bindAttachment(workspaceId, personaId, attachmentId),
    showResult: (attachment) => appendPersonaAttachment(queryClient, workspaceId, personaId, attachment),
  })
}

export function useAttachPersonaAttachmentFromExisting(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (sourceAttachmentId: string) =>
      personasApi.attachFromExisting(workspaceId, personaId, sourceAttachmentId),
    showResult: (attachment) => appendPersonaAttachment(queryClient, workspaceId, personaId, attachment),
  })
}

export function useDeletePersonaAttachment(workspaceId: string, personaId: string) {
  const queryClient = useQueryClient()
  return useActionMutation({
    mutationFn: (attachmentId: string) => personasApi.deleteAttachment(workspaceId, personaId, attachmentId),
    showResult: (_result, attachmentId) => {
      queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
        old ? { ...old, attachments: old.attachments.filter((a) => a.id !== attachmentId) } : old
      )
      void queryClient.invalidateQueries({ queryKey: personaKeys.config(workspaceId, personaId) })
    },
  })
}
