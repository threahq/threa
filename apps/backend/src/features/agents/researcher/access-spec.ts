import type { MemoAudience } from "@threahq/memory"
import type { Querier } from "../../../db"
import { DM_PARTICIPANT_COUNT, StreamTypes, Visibilities } from "@threahq/types"
import { StreamRepository, type Stream } from "../../streams"
import { StreamMemberRepository } from "../../streams"
import type { PeopleViewer } from "../../workspaces"

export type AgentAccessSpec =
  | { type: "user_full_access"; userId: string }
  | { type: "room_readable"; roomStreamId: string }
  | { type: "user_intersection"; userIds: [string, string] }

export interface ComputeAccessSpecParams {
  stream: Stream
  invokingUserId: string
}

export async function computeAgentAccessSpec(db: Querier, params: ComputeAccessSpecParams): Promise<AgentAccessSpec> {
  const { stream, invokingUserId } = params

  const effectiveStream = stream.rootStreamId
    ? await StreamRepository.findById(db, stream.workspaceId, stream.rootStreamId)
    : stream

  if (!effectiveStream) {
    return { type: "room_readable", roomStreamId: stream.id }
  }

  switch (effectiveStream.type) {
    case StreamTypes.SCRATCHPAD: {
      if (effectiveStream.visibility !== Visibilities.PRIVATE) {
        return { type: "room_readable", roomStreamId: effectiveStream.id }
      }
      const members = await StreamMemberRepository.list(db, stream.workspaceId, { streamId: effectiveStream.id })
      return members.every((m) => m.memberId === invokingUserId)
        ? { type: "user_full_access", userId: invokingUserId }
        : { type: "room_readable", roomStreamId: effectiveStream.id }
    }

    case StreamTypes.ASIDE:
      return { type: "user_full_access", userId: invokingUserId }

    case StreamTypes.DM: {
      const members = await StreamMemberRepository.list(db, stream.workspaceId, { streamId: effectiveStream.id })
      if (members.length !== DM_PARTICIPANT_COUNT) {
        throw new Error(
          `DM access spec requires exactly ${DM_PARTICIPANT_COUNT} members, got ${members.length} for ${effectiveStream.id}`
        )
      }
      const userIds: [string, string] = [members[0]!.memberId, members[1]!.memberId]
      return { type: "user_intersection", userIds }
    }

    default:
      return { type: "room_readable", roomStreamId: effectiveStream.id }
  }
}

export function resolveMemoViewer(spec: AgentAccessSpec): string | undefined {
  return spec.type === "user_full_access" ? spec.userId : undefined
}

export function memoAudienceForSpec(spec: AgentAccessSpec): MemoAudience {
  switch (spec.type) {
    case "user_full_access":
      return { kind: "users", userIds: [spec.userId] }
    case "user_intersection":
      return { kind: "users", userIds: spec.userIds }
    case "room_readable":
      return { kind: "room", roomStreamId: spec.roomStreamId }
  }
}

export function resolvePeopleViewer(spec: AgentAccessSpec, roomStreamId: string): PeopleViewer {
  return spec.type === "user_full_access" ? { kind: "user", userId: spec.userId } : { kind: "room", roomStreamId }
}
