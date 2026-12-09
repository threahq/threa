import { useActiveCall } from "@/stores/active-calls-store"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useCallId } from "./call-store-hooks"

export function useCallOnAnotherDevice(workspaceId: string | undefined, callId: string | undefined): boolean {
  const live = useActiveCall(workspaceId, callId)
  const selfUserId = useWorkspaceUserId(workspaceId ?? "")
  const localCallId = useCallId()
  if (!live || !selfUserId || !callId) return false
  if (localCallId === callId) return false
  return live.participantUserIds.includes(selfUserId)
}
