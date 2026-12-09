import { createContext, useContext, useCallback, useMemo, useRef } from "react"
import type { ReactNode } from "react"
import type { ContentRange, JSONContent } from "@threahq/types"

export interface QuoteReplyData {
  messageId: string
  streamId: string
  authorName: string
  authorId: string
  actorType: string
  snippet: string
  version: number | null
  range: ContentRange | null
}

interface QuoteReplyContextValue {
  triggerQuoteReply: (data: QuoteReplyData) => void
  registerHandler: (handler: (data: QuoteReplyData) => void) => () => void
}

const QuoteReplyCtx = createContext<QuoteReplyContextValue | null>(null)

export function QuoteReplyProvider({ children, disabled }: { children: ReactNode; disabled?: boolean }) {
  const handlerRef = useRef<((data: QuoteReplyData) => void) | null>(null)

  const registerHandler = useCallback((handler: (data: QuoteReplyData) => void) => {
    handlerRef.current = handler
    return () => {
      handlerRef.current = null
    }
  }, [])

  const triggerQuoteReply = useCallback((data: QuoteReplyData) => {
    handlerRef.current?.(data)
  }, [])

  const value = useMemo(() => ({ triggerQuoteReply, registerHandler }), [triggerQuoteReply, registerHandler])

  if (disabled) return <>{children}</>

  return <QuoteReplyCtx.Provider value={value}>{children}</QuoteReplyCtx.Provider>
}

export function useQuoteReply(): QuoteReplyContextValue | null {
  return useContext(QuoteReplyCtx)
}

export function appendQuoteReplyNode(content: JSONContent, data: QuoteReplyData): JSONContent {
  const quoteNode: JSONContent = {
    type: "quoteReply",
    attrs: {
      messageId: data.messageId,
      streamId: data.streamId,
      authorName: data.authorName,
      authorId: data.authorId,
      actorType: data.actorType,
      snippet: data.snippet,
      version: data.version,
      range: data.range,
    },
  }

  const trimmedBlocks = [...(content.content ?? [])]
  while (
    trimmedBlocks.length > 0 &&
    trimmedBlocks[trimmedBlocks.length - 1].type === "paragraph" &&
    (trimmedBlocks[trimmedBlocks.length - 1].content?.length ?? 0) === 0
  ) {
    trimmedBlocks.pop()
  }

  return { type: "doc", content: [...trimmedBlocks, quoteNode, { type: "paragraph" }] }
}
