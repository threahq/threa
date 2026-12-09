import { createSelectorContext } from "@/lib/selector-context"

const EMPTY_OVERLAY: ReadonlySet<string> = new Set()

export interface ReadFrontier {
  sequence: string | null
  overlay: ReadonlySet<string>
}

export const ReadFrontierContext = createSelectorContext<ReadFrontier>({ sequence: null, overlay: EMPTY_OVERLAY })

export type RowReadState = "read" | "unread" | "ungated"

export function rowReadState(
  eventSequence: string | null | undefined,
  messageId: string | null | undefined,
  frontier: ReadFrontier
): RowReadState {
  if (messageId != null && frontier.overlay.has(messageId)) return "read"
  if (frontier.sequence === null || eventSequence == null) return "ungated"
  return BigInt(eventSequence) > BigInt(frontier.sequence) ? "unread" : "read"
}

export function useRowReadState(
  eventSequence: string | null | undefined,
  messageId: string | null | undefined
): RowReadState {
  return ReadFrontierContext.useSelector((frontier) => rowReadState(eventSequence, messageId, frontier))
}
