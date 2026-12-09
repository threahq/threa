import { api } from "./client"

export const onboardingApi = {
  async meetAriadne(workspaceId: string): Promise<{ streamId: string }> {
    return api.post<{ streamId: string }>(`/api/workspaces/${workspaceId}/onboarding/meet-ariadne`, {})
  },
}
