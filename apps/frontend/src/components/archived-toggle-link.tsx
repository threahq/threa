import { Link } from "react-router-dom"
import { Archive } from "@/components/icons"
import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function ArchivedToggleLink({ to, archived }: { to: string; archived: boolean }) {
  return (
    <Link
      to={to}
      replace
      aria-pressed={archived}
      aria-label="Archived"
      className={cn(
        buttonVariants({ variant: archived ? "secondary" : "ghost", size: "md" }),
        "shrink-0 gap-1.5 text-xs"
      )}
    >
      <Archive className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Archived</span>
    </Link>
  )
}
