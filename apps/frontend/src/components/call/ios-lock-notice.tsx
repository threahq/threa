import { Notice } from "@/components/ui/notice"
import { isIosWebKit } from "@/lib/platform"

export function IosLockNotice({ className }: { className?: string }) {
  if (!isIosWebKit()) return null
  return (
    <Notice tone="neutral" className={className} data-testid="call-ios-lock-notice">
      Locking your phone ends this call.
    </Notice>
  )
}
