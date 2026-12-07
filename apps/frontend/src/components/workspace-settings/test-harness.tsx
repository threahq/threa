import type { ReactElement } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
import type { WorkspaceBootstrap, WorkspacePermissionSlug } from "@threahq/types"
import { render } from "@/test"
import { SettingsProvider } from "@/contexts"
import { vi } from "vitest"
import * as workspacesModule from "@/hooks/use-workspaces"
import { workspaceKeys } from "@/hooks/use-workspaces"

export const TEST_WORKSPACE_ID = "ws_1"

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.search}</output>
}

/**
 * Mounts a workspace settings page inside the providers the settings window
 * gives it. `permissions: null` leaves the bootstrap unloaded. Stored workspace
 * settings come from `seedWorkspaceSettings` before the render.
 */
export function renderWorkspaceSettings(
  ui: ReactElement,
  {
    permissions,
    route = "/?settings=workspace-defaults",
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  }: {
    permissions: WorkspacePermissionSlug[] | null
    route?: string
    queryClient?: QueryClient
  }
) {
  if (permissions !== null) {
    vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(permissions)
    queryClient.setQueryData(workspaceKeys.bootstrap(TEST_WORKSPACE_ID), {} as WorkspaceBootstrap)
  }
  const result = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>
        <SettingsProvider>{ui}</SettingsProvider>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
  )
  return { ...result, queryClient }
}
