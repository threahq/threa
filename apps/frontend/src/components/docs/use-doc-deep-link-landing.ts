import { useEffect } from "react"
import { useSearchParams } from "react-router-dom"
import { requestBlockFocus } from "@/lib/docs/block-focus"

export function useDocDeepLinkLanding(docId: string | null, blockId: string | null): void {
  const [, setSearchParams] = useSearchParams()
  useEffect(() => {
    if (!docId || !blockId) return
    requestBlockFocus(docId, blockId)
    setSearchParams(
      (prev) => {
        prev.delete("m")
        return prev
      },
      { replace: true }
    )
  }, [docId, blockId, setSearchParams])
}
