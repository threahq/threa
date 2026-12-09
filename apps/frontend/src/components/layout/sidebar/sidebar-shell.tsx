import { createContext, useContext, type ReactNode } from "react"
import { ScrollArea } from "@/components/ui/scroll-area"

interface SidebarShellProps {
  header: ReactNode
  body: ReactNode
  footer?: ReactNode
}

const SidebarShellBody = createContext<ReactNode>(null)

function SidebarShellBodyOutlet() {
  return useContext(SidebarShellBody)
}

const SCROLL_BODY = (
  <ScrollArea className="h-full [&>div>div]:!block [&>div>div]:!w-full">
    <div className="p-2">
      <SidebarShellBodyOutlet />
    </div>
  </ScrollArea>
)

export function SidebarShell({ header, body, footer }: SidebarShellProps) {
  return (
    <div className="relative flex h-full flex-col">
      <div className="flex-shrink-0">{header}</div>

      <div className="flex-1 overflow-hidden">
        <SidebarShellBody.Provider value={body}>{SCROLL_BODY}</SidebarShellBody.Provider>
      </div>

      {footer && <div className="flex-shrink-0 border-t px-2 py-2">{footer}</div>}
    </div>
  )
}
