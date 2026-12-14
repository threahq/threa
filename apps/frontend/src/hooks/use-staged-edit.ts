import { useCallback, useState } from "react"
import type { JSONContent } from "@threahq/types"
import { clearStagedEdit, readStagedEdit, stageEditContent } from "@/lib/drafts/draft-staging"

export function useStagedEdit({
  workspaceId,
  editKey,
  original,
  sealed,
}: {
  workspaceId: string
  editKey: string
  original: JSONContent
  sealed: boolean
}) {
  const [initial] = useState(() => (sealed ? null : readStagedEdit(workspaceId, editKey)) ?? original)

  const stage = useCallback(
    (content: JSONContent) => {
      if (!sealed) stageEditContent(workspaceId, editKey, content)
    },
    [workspaceId, editKey, sealed]
  )
  const clear = useCallback(() => clearStagedEdit(workspaceId, editKey), [workspaceId, editKey])

  return { initial, stage, clear }
}
