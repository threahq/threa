import { MessageRowSkeleton, type MessageRowSkeletonShape } from "@/components/message/message-row-skeleton"

const ROWS: MessageRowSkeletonShape[] = [
  { continuation: false, width: "w-11/12" },
  { continuation: true, width: "w-2/3" },
  { continuation: false, width: "w-3/4" },
]

export function TimelineSkeletonRows() {
  return (
    <div aria-hidden className="mx-auto w-full min-w-0 max-w-[800px] py-3 sm:py-6">
      {ROWS.map((row, i) => (
        <MessageRowSkeleton key={i} {...row} className="px-timeline-gutter" />
      ))}
    </div>
  )
}

export function TimelineSkeleton() {
  return (
    <div className="h-full overflow-hidden [scrollbar-gutter:stable]">
      <TimelineSkeletonRows />
    </div>
  )
}
