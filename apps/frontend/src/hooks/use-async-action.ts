import { useCallback, useRef, useState } from "react"
import { toast } from "sonner"

export function useAsyncAction(
  action: () => Promise<unknown> | unknown,
  opts?: { errorMessage?: string }
): { pending: boolean; run: () => void } {
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const actionRef = useRef(action)
  actionRef.current = action
  const errorMessage = opts?.errorMessage

  const run = useCallback(() => {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    Promise.resolve()
      .then(() => actionRef.current())
      .catch(() => {
        if (errorMessage) toast.error(errorMessage)
      })
      .finally(() => {
        pendingRef.current = false
        setPending(false)
      })
  }, [errorMessage])

  return { pending, run }
}
