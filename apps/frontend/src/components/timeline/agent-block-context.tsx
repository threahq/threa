import { createContext, useContext, useMemo, type ReactNode } from "react"
import type { JSONContent } from "@threahq/types"

export interface AgentBlockData {
  authorId: string
  authorName: string
  content: JSONContent[]
}

interface AgentBlockContextValue {
  insertAgentBlock: (data: AgentBlockData) => void
}

const AgentBlockCtx = createContext<AgentBlockContextValue | null>(null)

export function AgentBlockProvider({
  onInsert,
  children,
}: {
  onInsert: (data: AgentBlockData) => void
  children: ReactNode
}) {
  const value = useMemo(() => ({ insertAgentBlock: onInsert }), [onInsert])
  return <AgentBlockCtx.Provider value={value}>{children}</AgentBlockCtx.Provider>
}

export function useAgentBlock(): AgentBlockContextValue | null {
  return useContext(AgentBlockCtx)
}

export function appendAgentBlockNode(content: JSONContent, data: AgentBlockData): JSONContent {
  const agentNode: JSONContent = {
    type: "agentBlock",
    attrs: { authorId: data.authorId, authorName: data.authorName },
    content: data.content.length > 0 ? data.content : [{ type: "paragraph" }],
  }

  const blocks = [...(content.content ?? [])]
  while (
    blocks.length > 0 &&
    blocks[blocks.length - 1].type === "paragraph" &&
    (blocks[blocks.length - 1].content?.length ?? 0) === 0
  ) {
    blocks.pop()
  }

  return { ...content, type: content.type ?? "doc", content: [...blocks, agentNode, { type: "paragraph" }] }
}
