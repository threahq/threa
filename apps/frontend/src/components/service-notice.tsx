import type { ReactNode } from "react"
import { useServiceNotice } from "@/hooks/use-service-notice"

export function ServiceNotice({ children, enabled }: { children: ReactNode; enabled: boolean }) {
  const { data: message } = useServiceNotice(enabled)
  if (!enabled) return children

  return (
    <div className={message ? "flex h-[var(--viewport-height,100dvh)] flex-col" : "contents"}>
      <div
        role="status"
        className={
          message
            ? "shrink-0 bg-amber-100 px-4 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] text-center text-sm font-medium [overflow-wrap:anywhere] text-amber-950 dark:bg-amber-950 dark:text-amber-100"
            : undefined
        }
      >
        {message}
      </div>
      <div className={message ? "min-h-0 flex-1 overflow-auto [--app-shell-height:100%]" : "contents"}>{children}</div>
    </div>
  )
}
