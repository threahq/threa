import { useState } from "react"
import { getWorkspaceIconUrl, workspaceIconTileFor } from "@threahq/types"
import { cn } from "@/lib/utils"

interface WorkspaceIconProps {
  workspaceId: string
  name: string
  iconKey: string | null
  /** The app's origin; icons are served by the app, not the backoffice. Empty when unset, undefined while the config loads. */
  appBaseUrl: string | undefined
  size: number
  className?: string
}

export function WorkspaceIcon({ workspaceId, name, iconKey, appBaseUrl, size, className }: WorkspaceIconProps) {
  const path = getWorkspaceIconUrl(workspaceId, iconKey, workspaceIconTileFor(size))
  const src = path && appBaseUrl ? `${appBaseUrl}${path}` : undefined
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const showImage = src !== undefined && failedSrc !== src
  const showLetter = !showImage && !(path !== undefined && appBaseUrl === undefined)

  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-md",
        showLetter && "bg-muted text-sm font-semibold text-muted-foreground",
        className
      )}
      style={{ width: size, height: size }}
    >
      {showImage && (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          className="h-full w-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      )}
      {showLetter && (name[0] ?? "?").toUpperCase()}
    </span>
  )
}
