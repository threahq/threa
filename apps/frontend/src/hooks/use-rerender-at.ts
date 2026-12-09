import { useEffect, useReducer } from "react"

const MAX_TIMEOUT_MS = 2_147_483_647

export function useRerenderAt(instant: string | null | undefined): void {
  const [tick, rerender] = useReducer((n: number) => n + 1, 0)

  useEffect(() => {
    if (!instant) return
    const delay = new Date(instant).getTime() - Date.now()
    if (delay <= 0) return
    const timer = setTimeout(rerender, Math.min(delay, MAX_TIMEOUT_MS))
    return () => clearTimeout(timer)
  }, [instant, tick])
}
