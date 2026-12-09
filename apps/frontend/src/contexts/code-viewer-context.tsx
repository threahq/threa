import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import { CodeViewer, type CodeViewerItem } from "@/components/code-viewer"

interface CodeViewerContextValue {
  open: (item: CodeViewerItem) => void
  close: () => void
}

const CodeViewerContext = createContext<CodeViewerContextValue | null>(null)

interface CodeViewerProviderProps {
  children: ReactNode
}

export function CodeViewerProvider({ children }: CodeViewerProviderProps) {
  const [item, setItem] = useState<CodeViewerItem | null>(null)
  const [openId, setOpenId] = useState(0)

  const open = useCallback((next: CodeViewerItem) => {
    setItem(next)
    setOpenId((id) => id + 1)
  }, [])
  const close = useCallback(() => setItem(null), [])

  const value = useMemo<CodeViewerContextValue>(() => ({ open, close }), [open, close])

  return (
    <CodeViewerContext.Provider value={value}>
      {children}
      {item && <CodeViewer key={openId} item={item} onClose={close} />}
    </CodeViewerContext.Provider>
  )
}

export function useCodeViewerOptional(): CodeViewerContextValue | null {
  return useContext(CodeViewerContext)
}
