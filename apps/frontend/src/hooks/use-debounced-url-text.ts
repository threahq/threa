import { useCallback, useEffect, useRef, useState } from "react"

interface DebouncedUrlTextOptions {
  value: string
  onCommit: (next: string) => void
  delayMs?: number
}

const DEFAULT_DELAY_MS = 200

export function useDebouncedUrlText({ value, onCommit, delayMs = DEFAULT_DELAY_MS }: DebouncedUrlTextOptions) {
  const [draft, setDraftState] = useState(value)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastWrittenRef = useRef(value)

  const commitRef = useRef(onCommit)
  useEffect(() => {
    commitRef.current = onCommit
  }, [onCommit])

  useEffect(() => {
    if (value === lastWrittenRef.current) return
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    lastWrittenRef.current = value
    setDraftState(value)
  }, [value])

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const setDraft = useCallback(
    (next: string) => {
      setDraftState(next)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        lastWrittenRef.current = next
        commitRef.current(next)
      }, delayMs)
    },
    [delayMs]
  )

  return { draft, setDraft }
}
