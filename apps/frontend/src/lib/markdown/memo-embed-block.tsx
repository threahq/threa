import { useState } from "react"
import { useParams } from "react-router-dom"
import type { MemoEmbedSummary } from "@threahq/types"
import { cn } from "@/lib/utils"
import { MemoEmbedCardBody, MemoEmbedDate } from "@/components/memo-embed/card-body"
import { MemoPreviewDialog } from "@/components/memo/memo-preview-dialog"
import { surfaceVariants } from "@/components/ui/surface"

interface MemoEmbedBlockProps {
  memoId: string
  title: string
  summary: MemoEmbedSummary | null
}

export function MemoEmbedBlock({ memoId, title, summary }: MemoEmbedBlockProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const [open, setOpen] = useState(false)

  const card = (
    <div
      className={cn(
        surfaceVariants({ kind: "raised" }),
        "px-3 py-2 text-sm",
        "transition-colors group-hover:bg-muted/40"
      )}
      data-type="memo-embed"
    >
      <MemoEmbedCardBody summary={summary} fallbackTitle={title} trailing={<MemoEmbedDate summary={summary} />} />
    </div>
  )

  if (!workspaceId) return <div className="my-1">{card}</div>

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className={cn(
          "group my-1 block w-full rounded-control text-left",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        )}
      >
        {card}
      </button>
      <MemoPreviewDialog
        open={open}
        onOpenChange={setOpen}
        workspaceId={workspaceId}
        memoId={memoId}
        fallbackTitle={summary?.title || title}
      />
    </>
  )
}
