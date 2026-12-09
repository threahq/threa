import { createContext, useContext } from "react"

const HostArchivedContext = createContext(false)

export const HostArchivedProvider = HostArchivedContext.Provider

export function useHostArchived(): boolean {
  return useContext(HostArchivedContext)
}
