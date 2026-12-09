import { api, postAvatarUpload } from "./client"
import type {
  ForkPersonaInput,
  PersonaAttachmentItem,
  PersonaConfigPatch,
  PersonaConfigResponse,
  PersonaConfigRevision,
  PersonaDraftState,
  PersonaListItem,
  PersonaResolvedConfig,
  UpdatePersonaCustomInput,
} from "@threahq/types"

export interface PersonaOverrideConflict {
  patch: PersonaConfigPatch
  updatedAt: string
}

export interface PersonaCustomConflict {
  config: PersonaResolvedConfig
  updatedAt: string
}

export const personasApi = {
  async list(workspaceId: string): Promise<PersonaListItem[]> {
    const { personas } = await api.get<{ personas: PersonaListItem[] }>(`/api/workspaces/${workspaceId}/personas`)
    return personas
  },

  async listArchived(workspaceId: string): Promise<PersonaListItem[]> {
    const { personas } = await api.get<{ personas: PersonaListItem[] }>(
      `/api/workspaces/${workspaceId}/personas/archived`
    )
    return personas
  },

  getConfig(workspaceId: string, personaId: string): Promise<PersonaConfigResponse> {
    return api.get<PersonaConfigResponse>(`/api/workspaces/${workspaceId}/personas/${personaId}/config`)
  },

  async fork(workspaceId: string, input: ForkPersonaInput): Promise<PersonaListItem> {
    const { persona } = await api.post<{ persona: PersonaListItem }>(`/api/workspaces/${workspaceId}/personas`, input)
    return persona
  },

  updateCustom(
    workspaceId: string,
    personaId: string,
    input: UpdatePersonaCustomInput
  ): Promise<{ persona: PersonaListItem; updatedAt: string | null }> {
    return api.put<{ persona: PersonaListItem; updatedAt: string | null }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}`,
      input
    )
  },

  async archive(workspaceId: string, personaId: string): Promise<PersonaListItem> {
    const { persona } = await api.post<{ persona: PersonaListItem }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/archive`
    )
    return persona
  },

  async unarchive(workspaceId: string, personaId: string): Promise<PersonaListItem> {
    const { persona } = await api.post<{ persona: PersonaListItem }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/unarchive`
    )
    return persona
  },

  uploadAvatar(
    workspaceId: string,
    personaId: string,
    file: File
  ): Promise<{ persona: PersonaListItem; updatedAt: string }> {
    return postAvatarUpload<{ persona: PersonaListItem; updatedAt: string }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/avatar`,
      file
    )
  },

  removeAvatar(workspaceId: string, personaId: string): Promise<{ persona: PersonaListItem; updatedAt: string }> {
    return api.delete<{ persona: PersonaListItem; updatedAt: string }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/avatar`
    )
  },

  async bindAttachment(workspaceId: string, personaId: string, attachmentId: string): Promise<PersonaAttachmentItem> {
    const { attachment } = await api.post<{ attachment: PersonaAttachmentItem }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/attachments`,
      { attachmentId }
    )
    return attachment
  },

  async attachFromExisting(
    workspaceId: string,
    personaId: string,
    sourceAttachmentId: string
  ): Promise<PersonaAttachmentItem> {
    const { attachment } = await api.post<{ attachment: PersonaAttachmentItem }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/attachments/from-existing`,
      { sourceAttachmentId }
    )
    return attachment
  },

  deleteAttachment(workspaceId: string, personaId: string, attachmentId: string): Promise<void> {
    return api.delete<void>(`/api/workspaces/${workspaceId}/personas/${personaId}/attachments/${attachmentId}`)
  },

  putOverride(
    workspaceId: string,
    personaId: string,
    input: { patch: PersonaConfigPatch; expectedUpdatedAt: string | null }
  ): Promise<{ persona: PersonaListItem; updatedAt: string | null }> {
    return api.put<{ persona: PersonaListItem; updatedAt: string | null }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/override`,
      input
    )
  },

  async listRevisions(workspaceId: string, personaId: string): Promise<PersonaConfigRevision[]> {
    const { revisions } = await api.get<{ revisions: PersonaConfigRevision[] }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/revisions`
    )
    return revisions
  },

  restoreRevision(
    workspaceId: string,
    personaId: string,
    revisionId: string,
    input: { expectedUpdatedAt: string | null }
  ): Promise<{ persona: PersonaListItem; updatedAt: string | null }> {
    return api.post<{ persona: PersonaListItem; updatedAt: string | null }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/revisions/${revisionId}/restore`,
      input
    )
  },

  async putDraft(workspaceId: string, personaId: string, patch: PersonaConfigPatch): Promise<PersonaDraftState> {
    const { draft } = await api.put<{ draft: PersonaDraftState }>(
      `/api/workspaces/${workspaceId}/personas/${personaId}/draft`,
      { patch }
    )
    return draft
  },

  async deleteDraft(workspaceId: string, personaId: string): Promise<void> {
    await api.delete<void>(`/api/workspaces/${workspaceId}/personas/${personaId}/draft`)
  },

  createTestStream(workspaceId: string, personaId: string): Promise<{ streamId: string }> {
    return api.post<{ streamId: string }>(`/api/workspaces/${workspaceId}/personas/${personaId}/draft/test-stream`)
  },
}
