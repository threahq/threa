import { OpenInAppIcon } from "@/components/icons"
import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"

export function SourceJumpLink({ href, label, className }: { href: string; label: string; className?: string }) {
  return (
    <Link
      to={href}
      aria-label={label}
      title={label}
      className={cn(
        "-my-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-muted-foreground hover:bg-primary/10 hover:text-foreground",
        className
      )}
    >
      <OpenInAppIcon className="h-3.5 w-3.5" aria-hidden="true" />
    </Link>
  )
}
