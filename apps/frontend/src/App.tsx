import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "react-router-dom"
import { AuthProvider, AccountScopeProvider } from "./auth"
import {
  AccountQueryClientProvider,
  ServicesProvider,
  PendingMessagesProvider,
  DictationCoordinatorProvider,
} from "./contexts"
import { router } from "./routes"
import { ServiceNotice } from "./components/service-notice"
import { TooltipProvider } from "./components/ui/tooltip"
import { useInlineEditPresenceAttribute } from "./hooks/use-inline-edit-presence-attribute"
import { AppUpdateProvider } from "./hooks/use-app-update"

declare const __E2E_BUILD__: boolean

const serviceNoticeEnabled = import.meta.env.PROD && !__E2E_BUILD__
const serviceNoticeQueryClient = new QueryClient()
const landAt = (path: string) => router.navigate(path, { replace: true })

export function App() {
  useInlineEditPresenceAttribute()

  return (
    <AppUpdateProvider>
      <QueryClientProvider client={serviceNoticeQueryClient}>
        <ServiceNotice enabled={serviceNoticeEnabled} router={router}>
          <AuthProvider>
            <AccountScopeProvider landAt={landAt}>
              <AccountQueryClientProvider>
                <ServicesProvider>
                  <PendingMessagesProvider>
                    <DictationCoordinatorProvider>
                      <TooltipProvider delayDuration={300}>
                        <RouterProvider router={router} />
                      </TooltipProvider>
                    </DictationCoordinatorProvider>
                  </PendingMessagesProvider>
                </ServicesProvider>
              </AccountQueryClientProvider>
            </AccountScopeProvider>
          </AuthProvider>
        </ServiceNotice>
      </QueryClientProvider>
    </AppUpdateProvider>
  )
}
