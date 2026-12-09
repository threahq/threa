import type { ReactNode } from "react"
import type { BoardLens } from "@threahq/types"
import { BoardModeBlock } from "./board-mode-block"
import { BoardLinkRow, ChatsLinkRow } from "./board-link-row"

export interface QuickLinksSlotOptions {
  isBoardPage: boolean
  quickLinks: ReactNode | null
  workspaceId: string
  userId: string | null
  lensTotals: Record<BoardLens, number> | null
  unreadStreamCount: number
}

export function buildQuickLinksSlot({
  isBoardPage,
  quickLinks,
  workspaceId,
  userId,
  lensTotals,
  unreadStreamCount,
}: QuickLinksSlotOptions): ReactNode {
  if (isBoardPage) {
    return (
      <>
        <ChatsLinkRow workspaceId={workspaceId} userId={userId} />
        {quickLinks}
        <BoardModeBlock workspaceId={workspaceId} lensTotals={lensTotals} unreadStreamCount={unreadStreamCount} />
      </>
    )
  }
  if (!quickLinks) return undefined
  return (
    <>
      <BoardLinkRow workspaceId={workspaceId} userId={userId} />
      {quickLinks}
    </>
  )
}
