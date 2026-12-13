import { integrationsApi, type IntegrationProvider } from "@/api/integrations"
import { useActionMutation } from "@/hooks/use-action-mutation"

export function useConnectIntegration(workspaceId: string) {
  return useActionMutation({
    mutationFn: (provider: IntegrationProvider) => integrationsApi.getInstallUrl(workspaceId, provider),
    showResult: (installUrl) => window.location.assign(installUrl),
  })
}
