import { api } from "./client"
import { v1 } from "./v1"
import type {
  WorkspaceInvitation,
  SendInvitationsInput,
  SendInvitationsResponse,
  CreateInvitationLinkInput,
  CreateInvitationLinkResponse,
  UpdateInvitationLinkInput,
  UpdateInvitationLinkResponse,
  InvitationLinkLookupResponse,
  ClaimInvitationLinkInput,
  ClaimInvitationLinkResponse,
} from "@threahq/types"

export const INVITATION_ERROR_CODES = {
  NOT_FOUND: "INVITATION_NOT_FOUND",
  REVOKED: "INVITATION_REVOKED",
  EXPIRED: "INVITATION_EXPIRED",
  EXHAUSTED: "INVITATION_EXHAUSTED",
  ALREADY_CLAIMED: "INVITATION_ALREADY_CLAIMED",
  EMAIL_MISMATCH: "INVITATION_EMAIL_MISMATCH",
  CLAIM_LIMIT: "INVITATION_CLAIM_LIMIT",
  ROLLOUT_UNAVAILABLE: "INVITATION_ROLLOUT_UNAVAILABLE",
  PREDATES_REMOVAL: "INVITATION_PREDATES_REMOVAL",
} as const

export type InvitationErrorCode = (typeof INVITATION_ERROR_CODES)[keyof typeof INVITATION_ERROR_CODES]

export function isInvitationErrorCode(code: string): code is InvitationErrorCode {
  return Object.values(INVITATION_ERROR_CODES).some((value) => value === code)
}

export const invitationKeys = {
  all: ["invitations"] as const,
  list: (workspaceId: string) => [...invitationKeys.all, workspaceId] as const,
}

export const invitationsApi = {
  async list(workspaceId: string): Promise<WorkspaceInvitation[]> {
    return v1.get<WorkspaceInvitation[]>(workspaceId, "/invitations")
  },

  async send(workspaceId: string, data: SendInvitationsInput): Promise<SendInvitationsResponse> {
    return v1.post<SendInvitationsResponse>(workspaceId, "/invitations", data)
  },

  async createLink(workspaceId: string, data: CreateInvitationLinkInput): Promise<CreateInvitationLinkResponse> {
    return v1.post<CreateInvitationLinkResponse>(workspaceId, "/invitations/links", data)
  },

  async updateLink(
    workspaceId: string,
    invitationId: string,
    data: UpdateInvitationLinkInput
  ): Promise<UpdateInvitationLinkResponse> {
    const invitation = await v1.patch<WorkspaceInvitation>(workspaceId, `/invitations/${invitationId}`, data)
    return { invitation }
  },

  async revoke(workspaceId: string, invitationId: string): Promise<void> {
    await v1.post(workspaceId, `/invitations/${invitationId}/revoke`)
  },

  async resend(workspaceId: string, invitationId: string): Promise<WorkspaceInvitation> {
    return v1.post<WorkspaceInvitation>(workspaceId, `/invitations/${invitationId}/resend`)
  },

  async lookupLink(token: string): Promise<InvitationLinkLookupResponse> {
    return api.get<InvitationLinkLookupResponse>(`/api/invitations/lookup?token=${encodeURIComponent(token)}`)
  },

  async claimLink(data: ClaimInvitationLinkInput): Promise<ClaimInvitationLinkResponse> {
    return api.post<ClaimInvitationLinkResponse>(`/api/invitations/claim`, data)
  },
}
