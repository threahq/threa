import { useEffect, useRef } from "react"
import { Lock, LockOpen, ShieldPlus, Wrench } from "@/components/icons"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  computeMissingActorWraps,
  getStreamKeyWraps,
  provisionOwnerStreamKey,
  reviveStaleActorWraps,
} from "@/lib/crypto/stream-key-cache"
import { useWorkspaceUserId } from "@/hooks/use-workspaces"
import { useStreamFromStore } from "@/stores/stream-store"
import { useE2eSession } from "@/stores/e2e-session-store"
import { useE2eUnlockOptional, type E2eUnlockContextValue } from "./e2e-unlock-provider"
import { Notice } from "@/components/ui/notice"

type EncryptionAction =
  | { kind: "setup"; unlock: E2eUnlockContextValue }
  | { kind: "unlock"; unlock: E2eUnlockContextValue; pending: boolean }

export const e2eKeyWrapKeys = {
  list: (workspaceId: string, streamId: string) => ["e2e-key-wraps", workspaceId, streamId] as const,
}

function useStreamKeyWrapsQuery(workspaceId: string, streamId: string | undefined, enabled: boolean) {
  const queryClient = useQueryClient()
  const queryKey = e2eKeyWrapKeys.list(workspaceId, streamId ?? "")
  return useQuery({
    queryKey,
    queryFn: () =>
      getStreamKeyWraps(workspaceId, streamId!, { refresh: queryClient.getQueryData(queryKey) !== undefined }),
    enabled: enabled && !!streamId,
    staleTime: 60_000,
  })
}

function useStreamEncryptionAction(workspaceId: string, encrypted: boolean): EncryptionAction | null {
  const unlock = useE2eUnlockOptional()
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")

  if (!encrypted || !unlock || !userId) return null
  switch (session.status) {
    case "no-key":
      return { kind: "setup", unlock }
    case "locked":
    case "unlocking":
      return { kind: "unlock", unlock, pending: session.status === "unlocking" }
    default:
      return null
  }
}

interface OwnerWrapRepair {
  repair: () => void
  pending: boolean
}

function useOwnerWrapRepair(workspaceId: string, streamId: string): OwnerWrapRepair | null {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const stream = useStreamFromStore(workspaceId, streamId)
  const queryClient = useQueryClient()

  const isRootScratchpad = stream != null && stream.rootStreamId == null
  const sessionReady = session.status === "unlocked" && !!session.keyId && !!session.publicKey

  const wrapsQuery = useStreamKeyWrapsQuery(workspaceId, streamId, sessionReady && isRootScratchpad)

  const repairMutation = useActionMutation({
    mutationFn: async () => {
      if (!session.keyId || !session.publicKey) throw new Error("Encryption session not ready")
      await provisionOwnerStreamKey({
        workspaceId,
        streamId,
        ownerKeyId: session.keyId,
        ownerPublicKey: session.publicKey,
      })
    },
    resultShownBy: "refetch: onSuccess invalidates the stream key wraps",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: e2eKeyWrapKeys.list(workspaceId, streamId) }),
  })

  if (!sessionReady || !isRootScratchpad) return null
  if (repairMutation.isPending || wrapsQuery.data?.wraps.length === 0) {
    return { repair: () => repairMutation.mutate(), pending: repairMutation.isPending }
  }
  return null
}

function useActorWrapRevive(workspaceId: string, streamId: string): void {
  const userId = useWorkspaceUserId(workspaceId)
  const session = useE2eSession(workspaceId, userId ?? "")
  const stream = useStreamFromStore(workspaceId, streamId)
  const queryClient = useQueryClient()
  const attemptedRef = useRef<string | null>(null)

  const rootStreamId = stream ? (stream.rootStreamId ?? streamId) : undefined
  const sessionReady = session.status === "unlocked" && !!session.keyId && !!session.privateKey

  const wrapsQuery = useStreamKeyWrapsQuery(workspaceId, rootStreamId, sessionReady)

  const data = wrapsQuery.data
  const ownerKeyId = session.keyId
  const ownerPrivateKey = session.privateKey

  useEffect(() => {
    if (!sessionReady || !data || !userId || !ownerKeyId || !ownerPrivateKey || !rootStreamId) return
    if (data.ownerUserId !== userId) return

    const missing = computeMissingActorWraps(data)
    if (missing.length === 0) return

    const signature = missing
      .map((m) => `${m.keyGeneration}:${m.recipient.recipientKeyId}`)
      .sort()
      .join(",")
    if (attemptedRef.current === signature) return
    attemptedRef.current = signature

    void reviveStaleActorWraps({ workspaceId, streamId: rootStreamId, userId, ownerKeyId, ownerPrivateKey })
      .then((result) => {
        if (result === "revived") {
          queryClient.invalidateQueries({ queryKey: e2eKeyWrapKeys.list(workspaceId, rootStreamId) })
        }
      })
      .catch((err) => {
        console.error("Failed to revive stale actor key wraps", err)
      })
  }, [sessionReady, data, userId, ownerKeyId, ownerPrivateKey, workspaceId, rootStreamId, queryClient])
}

export function StreamHeaderEncryptionAction({
  workspaceId,
  encrypted,
  streamId,
}: {
  workspaceId: string
  encrypted: boolean
  streamId?: string
}) {
  const action = useStreamEncryptionAction(workspaceId, encrypted)

  if (action?.kind === "setup") {
    return (
      <Button size="sm" variant="outline" className="shrink-0 gap-1 px-2" onClick={() => action.unlock.openSetup()}>
        <ShieldPlus className="h-3.5 w-3.5" />
        Set up encryption
      </Button>
    )
  }
  if (action?.kind === "unlock") {
    return (
      <Button
        size="sm"
        variant="outline"
        className="shrink-0 gap-1 px-2"
        disabled={action.pending}
        onClick={() => action.unlock.openUnlock()}
      >
        <LockOpen className="h-3.5 w-3.5" />
        {action.pending ? "Unlocking…" : "Unlock"}
      </Button>
    )
  }
  if (encrypted && streamId) {
    return <StreamHeaderRepairAction workspaceId={workspaceId} streamId={streamId} />
  }
  return null
}

function StreamHeaderRepairAction({ workspaceId, streamId }: { workspaceId: string; streamId: string }) {
  const repair = useOwnerWrapRepair(workspaceId, streamId)
  useActorWrapRevive(workspaceId, streamId)
  if (!repair) return null
  return (
    <Button
      size="sm"
      variant="outline"
      className="shrink-0 gap-1 px-2"
      disabled={repair.pending}
      onClick={() => repair.repair()}
    >
      <Wrench className="h-3.5 w-3.5" />
      {repair.pending ? "Finishing…" : "Finish setup"}
    </Button>
  )
}

export const ENCRYPTED_DICTATION_BLOCKED_REASON =
  "Dictation is off in encrypted chats, because transcribing would send your voice to the server."

export function ComposerEncryptionNotice({
  workspaceId,
  encrypted,
  streamId,
  className,
}: {
  workspaceId: string
  encrypted: boolean
  streamId?: string
  className?: string
}) {
  const action = useStreamEncryptionAction(workspaceId, encrypted)

  if (!action) {
    if (encrypted && streamId) {
      return <ComposerRepairNotice workspaceId={workspaceId} streamId={streamId} className={className} />
    }
    return null
  }

  const isSetup = action.kind === "setup"
  return (
    <EncryptionNoticeShell
      className={className}
      message={
        isSetup
          ? "Set up encryption to write in this scratchpad."
          : "This scratchpad is encrypted. Unlock it to read and write messages."
      }
      action={
        isSetup ? (
          <Button size="sm" variant="outline" className="shrink-0 gap-1 px-2" onClick={() => action.unlock.openSetup()}>
            <ShieldPlus className="h-3.5 w-3.5" />
            Set up
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="shrink-0 gap-1 px-2"
            disabled={action.pending}
            onClick={() => action.unlock.openUnlock()}
          >
            <LockOpen className="h-3.5 w-3.5" />
            {action.pending ? "Unlocking…" : "Unlock"}
          </Button>
        )
      }
    />
  )
}

function ComposerRepairNotice({
  workspaceId,
  streamId,
  className,
}: {
  workspaceId: string
  streamId: string
  className?: string
}) {
  const repair = useOwnerWrapRepair(workspaceId, streamId)
  if (!repair) return null
  return (
    <EncryptionNoticeShell
      className={className}
      message="This scratchpad's encryption wasn't finished. Finish setup to write messages."
      action={
        <Button
          size="sm"
          variant="outline"
          className="shrink-0 gap-1 px-2"
          disabled={repair.pending}
          onClick={() => repair.repair()}
        >
          <Wrench className="h-3.5 w-3.5" />
          {repair.pending ? "Finishing…" : "Finish setup"}
        </Button>
      }
    />
  )
}

function EncryptionNoticeShell({
  message,
  action,
  className,
}: {
  message: string
  action: React.ReactNode
  className?: string
}) {
  return (
    <Notice tone="neutral" icon={Lock} className={cn("mb-2 items-center", className)}>
      <div className="flex items-center justify-between gap-3">
        <span>{message}</span>
        <span className="text-foreground">{action}</span>
      </div>
    </Notice>
  )
}
