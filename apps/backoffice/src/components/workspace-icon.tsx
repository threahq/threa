import { useState } from "react"
import { getWorkspaceIconUrl } from "@threahq/types"
import { cn } from "@/lib/utils"

interface WorkspaceIconProps {
  workspaceId: string
  name: string
  iconKey: string | null
  /** The app's origin; icons are served by the app, not the backoffice. Empty when unset. */
  appBaseUrl: string
  size: number
  className?: string
}

export function WorkspaceIcon({ workspaceId, name, iconKey, appBaseUrl, size, className }: WorkspaceIconProps) {
  const path = getWorkspaceIconUrl(workspaceId, iconKey, 64)
  const src = path && appBaseUrl ? `${appBaseUrl}${path}` : undefined
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = src !== undefined && failedSrc !== src

  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-sm font-semibold text-muted-foreground",
        className
      )}
      style={{ width: size, height: size }}
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          decoding="async"
          className="h-full w-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        (name[0] ?? "?").toUpperCase()
      )}
    </span>
  )
}
