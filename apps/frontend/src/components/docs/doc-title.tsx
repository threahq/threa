import { useState } from "react"
import { RefreshCw } from "@/components/icons"
import { toast } from "sonner"
import { StreamTypes } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { InlineEdit } from "@/components/ui/inline-edit"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useRenameStream } from "@/hooks/use-rename-stream"
import { isProtectedRegenerableTitle, useRegenerateTitle } from "@/hooks/use-regenerate-title"
import { useStreamFromStore } from "@/stores/stream-store"
import type { CachedStream } from "@/stores/workspace-store"
import { streamFallbackLabel } from "@/lib/streams"
import { cn } from "@/lib/utils"

const TITLE_CLASS = "text-3xl font-semibold tracking-tight break-words"
const MAX_TITLE_LENGTH = 100
const UNTITLED = streamFallbackLabel(StreamTypes.DOC, "generic")

const pickTitle = (row: CachedStream) => ({
  displayName: row.displayName,
  displayNameSource: row.displayNameSource ?? null,
})

interface DocTitleProps {
  workspaceId: string
  docId: string
  canWrite: boolean
  onSubmit: () => void
  className?: string
}

export function DocTitle({ workspaceId, docId, canWrite, onSubmit, className }: DocTitleProps) {
  const stream = useStreamFromStore(workspaceId, docId, pickTitle)
  const { rename } = useRenameStream(workspaceId, docId)
  const current = stream?.displayName ?? ""
  const regeneration = useRegenerateTitle(workspaceId, { kind: "stream", stream: { id: docId }, currentTitle: current })
  const [editing, setEditing] = useState(false)

  if (!stream) {
    return (
      <div aria-hidden="true" className={cn(TITLE_CLASS, "invisible", className)}>
        &nbsp;
      </div>
    )
  }

  if (!canWrite) {
    return (
      <h1 className={cn(TITLE_CLASS, !stream.displayName && "text-muted-foreground", className)}>
        {stream.displayName || UNTITLED}
      </h1>
    )
  }

  const commit = async (next: string) => {
    try {
      await rename(next)
    } catch (error) {
      toast.error("Couldn't rename the doc")
      throw error
    }
  }

  return (
    <div className={cn("flex items-start gap-2", className)}>
      <InlineEdit
        value={current}
        editing={editing}
        onEditingChange={setEditing}
        onCommit={commit}
        onEnter={onSubmit}
        label="Doc title"
        placeholder={UNTITLED}
        maxLength={MAX_TITLE_LENGTH}
        wrap
        className={cn(TITLE_CLASS, "-my-1")}
      >
        <h1 className={cn("min-w-0", !current && "text-muted-foreground")}>{current || UNTITLED}</h1>
      </InlineEdit>
      {isProtectedRegenerableTitle(stream.displayName, stream.displayNameSource) && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-lg"
              aria-label="Regenerate title"
              className="-my-0.5 ml-auto"
              disabled={regeneration.isPending}
              onClick={() => void regeneration.regenerate().catch(() => undefined)}
            >
              <RefreshCw />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">Regenerate title</TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}
