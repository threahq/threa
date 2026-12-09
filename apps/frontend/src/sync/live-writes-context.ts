import { createContext, useContext } from "react"
import type { LiveCommitBatch } from "./catch-up-batch"

export const LiveWritesContext = createContext<LiveCommitBatch | null>(null)

export function useLiveWrites(): LiveCommitBatch | null {
  return useContext(LiveWritesContext)
}
