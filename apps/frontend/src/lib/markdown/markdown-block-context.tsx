import { createContext, useContext, type ReactNode } from "react"

export type MarkdownBlockKind =
  | "code"
  | "blockquote"
  | "quote-reply"
  | "description"
  | "message"
  | "board-card"
  | "run"
  | "agent-runs"

interface MarkdownBlockContextValue {
  messageId: string
}

const MarkdownBlockContext = createContext<MarkdownBlockContextValue | null>(null)

interface MarkdownBlockProviderProps {
  messageId: string | null
  children: ReactNode
}

export function MarkdownBlockProvider({ messageId, children }: MarkdownBlockProviderProps) {
  return (
    <MarkdownBlockContext.Provider value={messageId ? { messageId } : null}>{children}</MarkdownBlockContext.Provider>
  )
}

export function useMarkdownBlockContext(): MarkdownBlockContextValue | null {
  return useContext(MarkdownBlockContext)
}

const InsideCollapsibleBlockContext = createContext<boolean>(false)

interface InsideCollapsibleBlockProviderProps {
  active?: boolean
  children: ReactNode
}

export function InsideCollapsibleBlockProvider({ active = true, children }: InsideCollapsibleBlockProviderProps) {
  const parentInside = useContext(InsideCollapsibleBlockContext)
  return (
    <InsideCollapsibleBlockContext.Provider value={parentInside || active}>
      {children}
    </InsideCollapsibleBlockContext.Provider>
  )
}

export function useIsInsideCollapsibleBlock(): boolean {
  return useContext(InsideCollapsibleBlockContext)
}

const QuoteNestingDepthContext = createContext<number>(0)

export function QuoteNestingDepthProvider({ children }: { children: ReactNode }) {
  const parentDepth = useContext(QuoteNestingDepthContext)
  return <QuoteNestingDepthContext.Provider value={parentDepth + 1}>{children}</QuoteNestingDepthContext.Provider>
}

export function useQuoteNestingDepth(): number {
  return useContext(QuoteNestingDepthContext)
}

export function hashMarkdownBlock(content: string, namespace: string): string {
  const input = `${namespace}\u0000${content}`
  let hash = 5381
  for (let i = 0; i < input.length; i++) {
    hash = ((hash << 5) + hash) ^ input.charCodeAt(i)
    hash |= 0
  }
  return (hash >>> 0).toString(36)
}

export function composeBlockCollapseKey(messageId: string, kind: MarkdownBlockKind, contentHash: string): string {
  return `${messageId}:${kind}:${contentHash}`
}
