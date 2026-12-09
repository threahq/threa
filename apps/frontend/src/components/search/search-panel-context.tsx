import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { useSidebar } from "@/contexts/sidebar-context"
import { capture } from "@/lib/analytics/posthog"
import type { SearchRefinement } from "@threahq/types"

interface OpenSearchOptions {
  query?: string
}

interface SearchPanelContextValue {
  isOpen: boolean
  query: string
  setQuery: (query: string) => void
  refines: SearchRefinement[]
  setRefines: (refines: SearchRefinement[]) => void
  activeResultId: string | null
  setActiveResultId: (id: string | null) => void
  openSearch: (options?: OpenSearchOptions) => void
  closeSearch: () => void
  registerFocusHandler: (handler: (() => void) | null) => void
}

const SearchPanelContext = createContext<SearchPanelContextValue | null>(null)

export function SearchPanelProvider({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const navigate = useNavigate()
  const { state, isMobile, togglePinned, collapse } = useSidebar()
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [refines, setRefines] = useState<SearchRefinement[]>([])
  const [activeResultId, setActiveResultId] = useState<string | null>(null)

  const focusInputRef = useRef<(() => void) | null>(null)
  const registerFocusHandler = useCallback((handler: (() => void) | null) => {
    focusInputRef.current = handler
  }, [])

  const openSearch = useCallback(
    (options?: OpenSearchOptions) => {
      capture("search_opened")
      if (isMobile) {
        collapse()
        const params = new URLSearchParams()
        if (options?.query) params.set("q", options.query)
        const suffix = params.size > 0 ? `?${params.toString()}` : ""
        navigate(`/w/${workspaceId}/search${suffix}`)
        return
      }

      if (options?.query !== undefined) {
        setQuery(options.query)
        setRefines([])
        setActiveResultId(null)
      }
      setIsOpen(true)
      if (state !== "pinned") {
        togglePinned()
      }
      focusInputRef.current?.()
    },
    [isMobile, collapse, navigate, workspaceId, state, togglePinned]
  )

  const closeSearch = useCallback(() => {
    setIsOpen(false)
  }, [])

  const value = useMemo(
    () => ({
      isOpen,
      query,
      setQuery,
      refines,
      setRefines,
      activeResultId,
      setActiveResultId,
      openSearch,
      closeSearch,
      registerFocusHandler,
    }),
    [isOpen, query, refines, activeResultId, openSearch, closeSearch, registerFocusHandler]
  )

  return <SearchPanelContext.Provider value={value}>{children}</SearchPanelContext.Provider>
}

export function useSearchPanel() {
  const context = useContext(SearchPanelContext)
  if (!context) {
    throw new Error("useSearchPanel must be used within a SearchPanelProvider")
  }
  return context
}
