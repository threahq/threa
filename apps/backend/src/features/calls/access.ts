import type { Querier } from "../../db"
import { checkStreamAccess } from "../streams"
import { CallRepository, type Call } from "./repository"

export interface CallAccessResult {
  call: Call
}

export async function checkCallAccess(
  db: Querier,
  params: { workspaceId: string; userId: string; callId: string }
): Promise<CallAccessResult | null> {
  const call = await CallRepository.findById(db, params.workspaceId, params.callId)
  if (!call) return null

  const stream = await checkStreamAccess(db, call.streamId, params.workspaceId, params.userId)
  if (!stream) return null

  return { call }
}
