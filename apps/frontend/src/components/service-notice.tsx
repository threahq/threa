import { useSyncExternalStore, type ReactNode } from "react"
import type { createBrowserRouter } from "react-router-dom"
import { useServiceNotice } from "@/hooks/use-service-notice"
import { getCachedWsConfig, subscribeToCachedWsConfig } from "@/lib/cached-ws-config"
import { formatRegion, HOSTED_REGIONS, isHostedRegion } from "@/lib/regions"

interface ServiceNoticeProps {
  children: ReactNode
  enabled: boolean
  router: Pick<ReturnType<typeof createBrowserRouter>, "state" | "subscribe">
}

export function ServiceNotice({ children, enabled, router }: ServiceNoticeProps) {
  const workspaceId = useSyncExternalStore(
    router.subscribe,
    () => router.state.matches.find(({ params }) => params.workspaceId)?.params.workspaceId
  )
  const region = useSyncExternalStore(subscribeToCachedWsConfig, () =>
    workspaceId ? getCachedWsConfig(workspaceId)?.region : undefined
  )
  const { data: notice } = useServiceNotice(enabled)
  if (!enabled) return children

  const regions = isHostedRegion(region) ? [region] : HOSTED_REGIONS
  const regionalMessages = regions.flatMap((id) => {
    const message = notice?.regions?.[id]
    return message
      ? [
          <div key={id}>
            {formatRegion(id)}: {message}
          </div>,
        ]
      : []
  })
  const visible = Boolean(notice?.message || regionalMessages.length)

  return (
    <div className={visible ? "flex h-[var(--viewport-height,100dvh)] flex-col" : "contents"}>
      <div
        role="status"
        className={
          visible
            ? "max-h-[25dvh] shrink-0 overflow-y-auto bg-amber-100 px-4 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] text-center text-sm font-medium [overflow-wrap:anywhere] text-amber-950 dark:bg-amber-950 dark:text-amber-100"
            : undefined
        }
      >
        {notice?.message ?? regionalMessages}
      </div>
      <div className={visible ? "min-h-0 flex-1 overflow-auto [--app-shell-height:100%]" : "contents"}>{children}</div>
    </div>
  )
}
