import { useState } from "react"
import { MemoryIcon } from "@/components/icons"
import type { MemosCapturedEventPayload, StreamEvent } from "@threahq/types"
import { cn } from "@/lib/utils"
import { MemoPreviewDialog } from "@/components/memo/memo-preview-dialog"

interface MemoCapturedEventProps {
  event: StreamEvent
  workspaceId: string
}

export function MemoCapturedEvent({ event, workspaceId }: MemoCapturedEventProps) {
  const payload = event.payload as MemosCapturedEventPayload | undefined
  const [openMemo, setOpenMemo] = useState<{ memoId: string; title: string } | null>(null)
  if (!payload?.memos?.length) return null

  return (
    <div className="py-2 px-timeline-gutter text-center">
      <p className="text-sm text-muted-foreground">
        <MemoryIcon className="inline-block h-3.5 w-3.5 mr-1.5 -mt-0.5" aria-hidden="true" />
        Saved to memory:{" "}
        {payload.memos.map((memo, index) => (
          <span key={memo.memoId}>
            {index > 0 && ", "}
            <button
              type="button"
              onClick={() => setOpenMemo({ memoId: memo.memoId, title: memo.title })}
              aria-haspopup="dialog"
              className={cn(
                "font-medium text-foreground/80 underline-offset-2 hover:underline",
                "rounded-inline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              )}
            >
              {memo.title}
            </button>
          </span>
        ))}
      </p>
      <MemoPreviewDialog
        open={openMemo !== null}
        onOpenChange={(open) => {
          if (!open) setOpenMemo(null)
        }}
        workspaceId={workspaceId}
        memoId={openMemo?.memoId ?? ""}
        fallbackTitle={openMemo?.title ?? ""}
      />
    </div>
  )
}
