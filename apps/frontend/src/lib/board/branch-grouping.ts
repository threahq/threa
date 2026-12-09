import type { RenderableMessage } from "@/components/message/message-item"

export interface BranchStreamNode {
  parentStreamId: string | null
  rootStreamId: string | null
  parentAnchorId?: string | null
  parentMessageId?: string | null
}

export interface BranchNode {
  streamId: string
  depth: number
  displayDepth: number
  overflow: boolean
  forkMessageId: string | null
  messages: RenderableMessage[]
  children: BranchNode[]
}

export interface BranchGrouping {
  kind: "flat" | "soft" | "spanning"
  roots: BranchNode[]
  softSeam?: { streamId: string; afterMessageId: string | null; direction: "down" | "up" }
}

export interface BranchGroupingContext {
  streams: Map<string, BranchStreamNode>
  conversation: { streamId: string }
}

function timeMs(message: RenderableMessage): number {
  return new Date(message.createdAt).getTime()
}

const MAX_WALK = 64

export function groupBranches(messages: RenderableMessage[], ctx: BranchGroupingContext): BranchGrouping {
  const { streams, conversation } = ctx
  const ordered = [...messages].sort((a, b) => timeMs(a) - timeMs(b))

  const occupied: string[] = []
  const occupiedSet = new Set<string>()
  for (const message of ordered) {
    const streamId = message.streamId ?? conversation.streamId
    if (!occupiedSet.has(streamId)) {
      occupiedSet.add(streamId)
      occupied.push(streamId)
    }
  }

  const conversationRoot = streams.get(conversation.streamId)?.rootStreamId ?? conversation.streamId

  const messagesByStream = new Map<string, RenderableMessage[]>()
  for (const message of ordered) {
    const streamId = message.streamId ?? conversation.streamId
    const list = messagesByStream.get(streamId)
    if (list) list.push(message)
    else messagesByStream.set(streamId, [message])
  }

  const flatNode = (streamId: string): BranchNode => ({
    streamId,
    depth: 0,
    displayDepth: 0,
    overflow: false,
    forkMessageId: null,
    messages: messagesByStream.get(streamId) ?? [],
    children: [],
  })

  if (occupied.length <= 1) {
    return { kind: "flat", roots: [flatNode(occupied[0] ?? conversation.streamId)] }
  }

  let transitions = 0
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1].streamId ?? conversation.streamId
    const cur = ordered[i].streamId ?? conversation.streamId
    if (prev !== cur) transitions++
  }

  if (occupied.length === 2 && transitions === 1) {
    const firstStream = occupied[0]
    let idx = ordered.findIndex((m) => (m.streamId ?? conversation.streamId) !== firstStream)
    if (idx < 0) idx = ordered.length
    const secondStream = (ordered[idx]?.streamId ?? conversation.streamId) as string
    const run1 = ordered.slice(0, idx)
    const run2 = ordered.slice(idx)
    const dFirst = depthOf(firstStream, streams, conversationRoot)
    const dSecond = depthOf(secondStream, streams, conversationRoot)
    return {
      kind: "soft",
      roots: [
        { ...flatNode(firstStream), messages: run1 },
        { ...flatNode(secondStream), messages: run2 },
      ],
      softSeam: {
        streamId: secondStream,
        afterMessageId: run1.at(-1)?.id ?? null,
        direction: dSecond >= dFirst ? "down" : "up",
      },
    }
  }

  const depths = new Map<string, number>()
  for (const streamId of occupied) depths.set(streamId, depthOf(streamId, streams, conversationRoot))
  let minOccupied = Infinity
  for (const depth of depths.values()) if (depth < minOccupied) minOccupied = depth

  const nodesByStream = new Map<string, BranchNode>()
  for (const streamId of occupied) {
    const depth = depths.get(streamId) ?? 0
    const rel = depth - minOccupied
    nodesByStream.set(streamId, {
      streamId,
      depth,
      displayDepth: Math.min(rel, 2),
      overflow: rel > 2,
      forkMessageId: streams.get(streamId)?.parentAnchorId ?? streams.get(streamId)?.parentMessageId ?? null,
      messages: messagesByStream.get(streamId) ?? [],
      children: [],
    })
  }

  const roots: BranchNode[] = []
  for (const streamId of occupied) {
    if ((depths.get(streamId) ?? 0) !== minOccupied) continue
    const node = nodesByStream.get(streamId)!
    node.forkMessageId = null
    roots.push(node)
  }

  for (const streamId of occupied) {
    if ((depths.get(streamId) ?? 0) === minOccupied) continue
    const node = nodesByStream.get(streamId)!
    const ancestor = nearestOccupiedAncestor(streamId, streams, occupiedSet)
    if (ancestor && nodesByStream.has(ancestor)) {
      nodesByStream.get(ancestor)!.children.push(node)
    } else {
      node.forkMessageId = null
      roots[0].children.push(node)
    }
  }

  return { kind: "spanning", roots }
}

function depthOf(streamId: string, streams: Map<string, BranchStreamNode>, conversationRoot: string): number {
  let currentId = streamId
  let depth = 0
  for (let i = 0; i < MAX_WALK; i++) {
    if (currentId === conversationRoot) return depth
    const node = streams.get(currentId)
    if (!node) return 0
    if (node.parentStreamId == null) return depth
    depth++
    currentId = node.parentStreamId
  }
  return 0
}

function nearestOccupiedAncestor(
  streamId: string,
  streams: Map<string, BranchStreamNode>,
  occupied: Set<string>
): string | null {
  let currentId = streams.get(streamId)?.parentStreamId ?? null
  for (let i = 0; i < MAX_WALK; i++) {
    if (currentId == null) return null
    if (occupied.has(currentId)) return currentId
    const node = streams.get(currentId)
    if (!node) return null
    currentId = node.parentStreamId
  }
  return null
}

export interface BranchConversationView {
  conversationId: string
  threadStreamId: string
  forkMessageId: string
  title: string
  displayDepth: number
  overflow: boolean
  messages: RenderableMessage[]
  memberMessageIds: string[]
  settlingMessageIds?: string[]
  hiddenCount: number
  children: BranchConversationView[]
  pending?: boolean
}
