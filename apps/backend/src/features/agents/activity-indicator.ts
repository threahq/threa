import type { Server } from "socket.io"
import { StreamTypes, type Stream } from "@threahq/types"

export interface ParentActivityTarget {
  parentStreamId: string
  parentMessageId: string
}

export function parentActivityTarget(
  stream: Pick<Stream, "type" | "parentStreamId" | "parentAnchorId"> | null | undefined
): ParentActivityTarget | null {
  if (!stream || stream.type !== StreamTypes.THREAD) return null
  if (!stream.parentStreamId || !stream.parentAnchorId) return null
  return { parentStreamId: stream.parentStreamId, parentMessageId: stream.parentAnchorId }
}

export function emitAgentActivityStarted(
  io: Server,
  params: {
    workspaceId: string
    sessionId: string
    triggerMessageId: string | null
    personaName: string
    threadStreamId: string
    target: ParentActivityTarget
  }
): void {
  io.to(`ws:${params.workspaceId}:stream:${params.target.parentStreamId}`).emit("agent_session:activity_started", {
    sessionId: params.sessionId,
    triggerMessageId: params.triggerMessageId,
    personaName: params.personaName,
    threadStreamId: params.threadStreamId,
    parentMessageId: params.target.parentMessageId,
  })
}

export function emitAgentActivityEnded(
  io: Server,
  params: {
    workspaceId: string
    streamId: string
    parentStreamId: string | null | undefined
    sessionId: string
    triggerMessageId: string | null
  }
): void {
  if (!params.parentStreamId || params.parentStreamId === params.streamId) return
  io.to(`ws:${params.workspaceId}:stream:${params.parentStreamId}`).emit("agent_session:activity_ended", {
    sessionId: params.sessionId,
    triggerMessageId: params.triggerMessageId,
  })
}
