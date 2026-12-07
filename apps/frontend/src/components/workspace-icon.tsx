import { useState } from "react"
import { getWorkspaceIconUrl } from "@threahq/types"
import { ThreaLogo } from "@/components/threa-logo"
import { cn } from "@/lib/utils"

interface WorkspaceIconProps {
  workspaceId: string
  iconKey: string | null | undefined
  /** Pixels; the icon occupies exactly this square in every state. */
  size: number
  className?: string
}

/**
 * The workspace's icon, or the Threa logo when it has none or the image fails.
 * While the image loads the square stays empty: the logo never shows first.
 */
export function WorkspaceIcon({ workspaceId, iconKey, size, className }: WorkspaceIconProps) {
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const src = getWorkspaceIconUrl(workspaceId, iconKey, size <= 32 ? 64 : 256)
  const imageKey = `${workspaceId}:${iconKey}`
  const showImage = src !== undefined && failedKey !== imageKey

  return (
    <span
      aria-hidden
      className={cn("inline-flex shrink-0 items-center justify-center overflow-hidden", className)}
      style={{ width: size, height: size, borderRadius: showImage ? Math.round(size / 4) : undefined }}
    >
      {showImage ? (
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          draggable={false}
          decoding="async"
          className="h-full w-full object-cover"
          onError={() => setFailedKey(imageKey)}
        />
      ) : (
        <ThreaLogo size={size} />
      )}
    </span>
  )
}
