import { PanelLeft, PanelLeftClose } from "@/components/icons"
import { useSidebar } from "@/contexts"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

interface SidebarToggleProps {
  location: "sidebar" | "page"
  className?: string
}

export function SidebarToggle({ location, className }: SidebarToggleProps) {
  const { state, isMobile, togglePinned } = useSidebar()
  const isPinned = state === "pinned"
  const willCollapse = isPinned || (isMobile && state === "preview")

  const hidden = location === "page" && isPinned

  return (
    <div
      className={cn(
        "flex shrink-0 items-center overflow-hidden transition-[width,margin,transform,opacity] duration-200 ease-out",
        hidden ? "pointer-events-none ml-0 -mr-2 w-0 -translate-x-2 opacity-0" : "w-8 opacity-100",
        className
      )}
      aria-hidden={hidden}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={togglePinned}
            tabIndex={hidden ? -1 : 0}
            aria-label={willCollapse ? "Collapse sidebar" : "Pin sidebar"}
          >
            {willCollapse ? <PanelLeftClose className="h-4 w-4" /> : <PanelLeft className="h-4 w-4" />}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{willCollapse ? "Collapse sidebar" : "Pin sidebar"}</TooltipContent>
      </Tooltip>
    </div>
  )
}
