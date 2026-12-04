import { Link } from "react-router-dom"
import { cn } from "@/lib/utils"

/** A picker footer's way to the Emoji settings page, for viewers who can add one. */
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
      // Keeps focus in the composer or search field, so the picker isn't closed by a blur before the click lands.
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        "shrink-0 rounded-sm font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className
      )}
    >
      Add emoji
    </Link>
  )
}
