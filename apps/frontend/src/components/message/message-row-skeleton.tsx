import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { MESSAGE_ROW_CONTINUATION_PADDING, MESSAGE_ROW_HEAD_PADDING } from "./message-row-layout"

export interface MessageRowSkeletonShape {
  continuation: boolean
  width: string
}

export function MessageRowSkeleton({
  continuation,
  width,
  className,
}: MessageRowSkeletonShape & { className?: string }) {
  return (
    <div
      className={cn(
        "flex items-start gap-3",
        continuation ? MESSAGE_ROW_CONTINUATION_PADDING : MESSAGE_ROW_HEAD_PADDING,
        className
      )}
    >
      {continuation ? <div className="h-8 w-8 shrink-0" /> : <Skeleton className="h-8 w-8 shrink-0 rounded-control" />}
      <div className="min-w-0 flex-1">
        {!continuation && (
          <div className="mb-0.5 flex items-baseline gap-2">
            <Skeleton className="h-5 w-28" />
          </div>
        )}
        <Skeleton className={cn("h-[22px]", width)} />
      </div>
    </div>
  )
}
