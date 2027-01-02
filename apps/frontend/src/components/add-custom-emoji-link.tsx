import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"

export function AddCustomEmojiLink({
  href,
  onClick,
  className,
}: {
  href: string
  onClick?: () => void
  className?: string
}) {
  return (
    <Link
      to={href}
      onClick={onClick}
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        "shrink-0 rounded-inline font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
    >
      Add emoji
    </Link>
  )
}
