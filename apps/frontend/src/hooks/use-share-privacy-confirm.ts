import { useCallback, useEffect, useMemo, useState } from "react"
import type { JSONContent } from "@threahq/types"
import { contentSignature } from "@/lib/display-stamps"
import { surfacePrivacyConfirmToast } from "@/lib/share-privacy-toast"
import { useStableCallback } from "./use-stable-callback"

export function useSharePrivacyConfirm({
  toastId,
  content,
  confirmLabel,
  onConfirm,
}: {
  toastId: string
  content: JSONContent
  confirmLabel: string
  onConfirm: () => void
}): { block: (blockedContent: JSONContent) => void; clear: () => void } {
  const [blocked, setBlocked] = useState<{ toastId: string; signature: string } | null>(null)
  const confirm = useStableCallback(onConfirm)
  const signature = useMemo(() => (blocked ? contentSignature(content) : null), [blocked, content])

  useEffect(() => {
    if (!blocked) return
    if (blocked.toastId !== toastId || blocked.signature !== signature) {
      setBlocked(null)
      return
    }
    return surfacePrivacyConfirmToast(toastId, {
      confirmLabel,
      onConfirm: () => {
        setBlocked(null)
        confirm()
      },
      onCancel: () => setBlocked(null),
    })
  }, [blocked, signature, toastId, confirmLabel, confirm])

  const block = useCallback(
    (blockedContent: JSONContent) => setBlocked({ toastId, signature: contentSignature(blockedContent) }),
    [toastId]
  )
  const clear = useCallback(() => setBlocked(null), [])
  return { block, clear }
}
