import { useCallback, useMemo, useRef, useState } from "react"
import type { JSONContent } from "@threahq/types"
import { clearStagedEdit, readStagedEdit, stageEditContent } from "@/lib/drafts/draft-staging"
import { useStableCallback } from "@/hooks/use-stable-callback"

export function useStagedEdit({
  workspaceId,
  editKey,
  sealed,
  isUnchanged,
  close,
}: {
  workspaceId: string
  editKey: string
  sealed: boolean
  isUnchanged: () => boolean
  close: () => void | Promise<void>
}) {
  const [asking, setAsking] = useState(false)
  const revision = useRef(0)
  const read = useCallback((): JSONContent | null => readStagedEdit(workspaceId, editKey), [workspaceId, editKey])
  const stage = useCallback(
    (content: JSONContent) => {
      revision.current += 1
      if (!sealed) stageEditContent(workspaceId, editKey, content)
    },
    [workspaceId, editKey, sealed]
  )
  const clear = useCallback(() => clearStagedEdit(workspaceId, editKey), [workspaceId, editKey])
  const beginSave = useCallback(() => {
    const submitted = revision.current
    return () => {
      if (revision.current === submitted) clear()
    }
  }, [clear])
  const discard = useStableCallback(() => {
    clear()
    return close()
  })
  const requestClose = useStableCallback(() => {
    if (isUnchanged()) void discard()
    else setAsking(true)
  })

  return useMemo(
    () => ({
      read,
      stage,
      clear,
      beginSave,
      discard,
      requestClose,
      asking,
      discardDialog: { open: asking, onOpenChange: setAsking, onDiscard: () => void discard() },
    }),
    [read, stage, clear, beginSave, discard, requestClose, asking]
  )
}
