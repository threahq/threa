import { cn } from "@/lib/utils"
import { isIosWebKit } from "@/lib/platform"

export function IosLockNotice({ className }: { className?: string }) {
  if (!isIosWebKit()) return null
  return (
    <p
      className={cn("rounded-control bg-muted px-3 py-2 text-xs text-muted-foreground", className)}
      data-testid="call-ios-lock-notice"
    >
      Locking your phone ends this call.
    </p>
  )
}
