import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import type { QueryClient } from "@tanstack/react-query"
import { API_BASE } from "@/api/client"
import { FallbackLoader } from "@/components/fallback-loader"
import { ErrorView } from "@/components/error-view"
import { Button } from "@/components/ui/button"
import { accountHomePath } from "@/lib/last-workspace"
import { ThreaDatabase, accountDbName } from "@/db"
import { setActiveDb } from "@/db/database"
import { resumeSqliteMirror } from "@/db/sqlite-mirror/lifecycle"
import { drainPrefetchesOnOpen, watchPrefetchInbox } from "@/lib/sw-prefetch-inbox"
import { setStorageAccount } from "@/lib/account-storage"
import { makeQueryClient } from "@/contexts/query-client"
import { resetWorkspaceStoreCache } from "@/stores/workspace-store"
import { resetWorkspaceTableRegistry } from "@/stores/workspace-table-registry"
import { resetActorLookups } from "@/stores/actor-lookup"
import { bumpAccountGeneration } from "@/db/event-writes"
import { resetStreamStoreCache } from "@/stores/stream-store"
import { resetDraftStoreCache } from "@/stores/draft-store"
import { resetDraftContextCache } from "@/hooks/use-board-draft-context"
import { resetShareHandoffStoreCache } from "@/stores/composer-handoff-store"
import { resetComposeOverlayStoreCache } from "@/stores/compose-overlay-store"
import { resetBoardFlashStoreCache } from "@/stores/board-flash-store"
import { resetSidebarHeldThreadsStore } from "@/stores/sidebar-held-threads-store"
import { resetAsideStoreCache } from "@/stores/aside-store"
import { resetBoardUnreadLatches } from "@/stores/board-unread-latch-store"
import { resetConversationMessageSnapshots } from "@/stores/conversation-messages-store"
import { resetReferenceSourceStoreCache } from "@/stores/reference-source-store"
import { resetSnippetRequestStoreCache } from "@/stores/snippet-request-store"
import { resetConversationReplyOpenStoreCache } from "@/stores/conversation-reply-open-store"
import { resetE2eSessionStoreCache } from "@/stores/e2e-session-store"
import { resetCallStoreCache } from "@/stores/call-store"
import { clearCallLifecycleLog } from "@/calls/lifecycle-log"
import { resetIncomingCallStoreCache } from "@/stores/incoming-call-store"
import { resetFloatingSurfaceGeometryStoreCache } from "@/stores/floating-surface-geometry-store"
import { resetRevealGate } from "@/sync/reveal-gate"
import { resetActiveCallsStore } from "@/stores/active-calls-store"
import { resetAgentActivityStore } from "@/stores/agent-activity-store"
import { resetApplyWindow } from "@/stores/apply-window"
import { resetUploadManager } from "@/lib/uploads/upload-manager"
import { isRetirementCurrent, retireAccountWork } from "@/sync/account-fence"
import { resetRowConfirmations } from "@/sync/bootstrap-diff"
import { useAuth } from "./hooks"
import type { User } from "./types"

const NO_ACCOUNT_KEY = "__no_account__"
const PRE_AUTH_ID = "__pre_auth__"
const AUTH_CHANNEL = "threa-auth"

interface SwitchedMessage {
  type: "switched"
  activeWorkosUserId: string
}

export interface SwitchAccountOptions {
  identity?: User | null
  landing?: "account-home" | "keep-location"
}

export interface AccountScopeValue {
  activeWorkosUserId: string | null
  getDb: () => ThreaDatabase
  getQueryClient: () => QueryClient
  switchAccount: (targetUserId: string, opts?: SwitchAccountOptions) => Promise<void>
}

const AccountScopeContext = createContext<AccountScopeValue | null>(null)

export function useAccountScope(): AccountScopeValue {
  const ctx = useContext(AccountScopeContext)
  if (!ctx) {
    throw new Error("useAccountScope must be used within an AccountScopeProvider")
  }
  return ctx
}

export function useAccountScopeOptional(): AccountScopeValue | null {
  return useContext(AccountScopeContext)
}

export function useStorageReconnecting(): boolean {
  const db = useAccountScopeOptional()?.getDb() ?? null
  const subscribe = useCallback((listener: () => void) => db?.onStorageReconnecting(listener) ?? (() => {}), [db])
  return useSyncExternalStore(subscribe, () => db?.storageReconnecting ?? false)
}

export function flushModuleStoreCaches(): void {
  resetWorkspaceStoreCache()
  resetWorkspaceTableRegistry()
  resetActorLookups()
  bumpAccountGeneration()
  resetRowConfirmations()
  resetStreamStoreCache()
  resetDraftStoreCache()
  resetDraftContextCache()
  resetShareHandoffStoreCache()
  resetSnippetRequestStoreCache()
  resetReferenceSourceStoreCache()
  resetConversationReplyOpenStoreCache()
  resetE2eSessionStoreCache()
  resetComposeOverlayStoreCache()
  resetBoardFlashStoreCache()
  resetSidebarHeldThreadsStore()
  resetAsideStoreCache()
  resetBoardUnreadLatches()
  resetConversationMessageSnapshots()
  resetCallStoreCache()
  clearCallLifecycleLog()
  resetIncomingCallStoreCache()
  resetActiveCallsStore()
  resetFloatingSurfaceGeometryStoreCache()
  resetAgentActivityStore()
  resetRevealGate()
  resetApplyWindow()
  resetUploadManager()
}

interface AccountScopeProviderProps {
  children: ReactNode
  landAt: (path: string) => void | Promise<unknown>
}

const LANDING_TIMEOUT_MS = 5000

function LandingFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex h-screen w-screen items-center justify-center">
      <ErrorView
        title="Couldn't open this account"
        description="You're signed in to the right account, but we couldn't reach its home page."
      >
        <Button onClick={onRetry}>Try again</Button>
      </ErrorView>
    </div>
  )
}

export function AccountScopeProvider({ children, landAt }: AccountScopeProviderProps) {
  const { activeWorkosUserId: effectiveId, activateAccount } = useAuth()

  const [pendingLanding, setPendingLanding] = useState<{ owner: string; path: string } | null>(null)
  const landingOwner = useRef<string | null>(null)
  const [landingFailed, setLandingFailed] = useState(false)
  const [landingAttempt, setLandingAttempt] = useState(0)
  const [adopted, setAdopted] = useState<{ id: string | null } | null>(null)
  const [resumeNonce, setResumeNonce] = useState(0)

  const dbRegistry = useRef(new Map<string, ThreaDatabase>())
  const qcRegistry = useRef(new Map<string, QueryClient>())

  const resolveDb = useCallback((id: string): ThreaDatabase => {
    let inst = dbRegistry.current.get(id)
    if (!inst) {
      inst = new ThreaDatabase(accountDbName(id), id)
      resumeSqliteMirror(inst)
      drainPrefetchesOnOpen(inst)
      dbRegistry.current.set(id, inst)
    }
    return inst
  }, [])

  const resolveQueryClient = useCallback((id: string): QueryClient => {
    let qc = qcRegistry.current.get(id)
    if (!qc) {
      qc = makeQueryClient()
      qcRegistry.current.set(id, qc)
    }
    return qc
  }, [])

  const handingOver = adopted === null || adopted.id !== effectiveId

  useEffect(() => {
    if (adopted && adopted.id === effectiveId) return
    const outgoing = adopted?.id ?? null
    if (outgoing) {
      qcRegistry.current.get(outgoing)?.cancelQueries()
      flushModuleStoreCaches()
      if (landingOwner.current !== effectiveId) {
        landingOwner.current = effectiveId
        setPendingLanding(effectiveId ? { owner: effectiveId, path: accountHomePath(effectiveId) } : null)
        setLandingFailed(false)
      }
    }
    if (effectiveId) setActiveDb(resolveDb(effectiveId))
    setStorageAccount(effectiveId)
    setAdopted({ id: effectiveId })
  }, [adopted, effectiveId, resolveDb])

  const adoptedId = adopted?.id ?? null
  useEffect(() => (adoptedId ? watchPrefetchInbox(resolveDb(adoptedId)) : undefined), [adoptedId, resolveDb])

  const effectiveIdRef = useRef(effectiveId)
  effectiveIdRef.current = effectiveId
  const channelRef = useRef<BroadcastChannel | null>(null)

  const adoptAccount = useCallback(
    (targetUserId: string, identity: User | null, landing: "account-home" | "keep-location") => {
      landingOwner.current = targetUserId
      activateAccount(targetUserId, identity)
      setLandingFailed(false)
      setPendingLanding(
        landing === "account-home" ? { owner: targetUserId, path: accountHomePath(targetUserId) } : null
      )
    },
    [activateAccount]
  )

  useEffect(() => {
    const channel = new BroadcastChannel(AUTH_CHANNEL)
    channelRef.current = channel
    channel.onmessage = (e: MessageEvent) => {
      const data = e.data as Partial<SwitchedMessage> | null
      if (data?.type !== "switched" || !data.activeWorkosUserId) return
      if (data.activeWorkosUserId === effectiveIdRef.current) return
      adoptAccount(data.activeWorkosUserId, null, "account-home")
    }
    return () => {
      channel.close()
      channelRef.current = null
    }
  }, [adoptAccount])

  useEffect(() => {
    if (!pendingLanding || pendingLanding.owner !== effectiveId) return
    let settled = false
    const finish = (landed: boolean) => {
      if (settled) return
      settled = true
      if (landed) setPendingLanding(null)
      else setLandingFailed(true)
    }
    const timer = setTimeout(() => finish(false), LANDING_TIMEOUT_MS)
    void Promise.resolve(landAt(pendingLanding.path)).then(
      () => finish(true),
      () => finish(false)
    )
    return () => {
      settled = true
      clearTimeout(timer)
    }
  }, [pendingLanding, landAt, landingAttempt, effectiveId])

  const retryLanding = useCallback(() => {
    setLandingFailed(false)
    setLandingAttempt((n) => n + 1)
  }, [])

  const switchAccount = useCallback(
    async (targetUserId: string, opts?: SwitchAccountOptions): Promise<void> => {
      const retirement = await retireAccountWork()
      try {
        const res = await fetch(`${API_BASE}/api/accounts/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ targetUserId }),
        })
        if (!res.ok) {
          throw new Error(`Account switch failed (${res.status})`)
        }
        const { activeUserId } = (await res.json()) as { activeUserId: string }
        adoptAccount(activeUserId, opts?.identity ?? null, opts?.landing ?? "account-home")
        channelRef.current?.postMessage({
          type: "switched",
          activeWorkosUserId: activeUserId,
        } satisfies SwitchedMessage)
      } catch (err) {
        if (isRetirementCurrent(retirement)) setResumeNonce((n) => n + 1)
        throw err
      }
    },
    [adoptAccount]
  )

  const registryId = effectiveId ?? PRE_AUTH_ID
  const getDb = useCallback(() => resolveDb(registryId), [resolveDb, registryId])
  const getQueryClient = useCallback(() => resolveQueryClient(registryId), [resolveQueryClient, registryId])

  const value: AccountScopeValue = {
    activeWorkosUserId: effectiveId,
    getDb,
    getQueryClient,
    switchAccount,
  }

  let body: ReactNode
  if (landingFailed) body = <LandingFailed onRetry={retryLanding} />
  else if (handingOver || pendingLanding) body = <FallbackLoader />
  else body = <ScopedRoot key={`${effectiveId ?? NO_ACCOUNT_KEY}#${resumeNonce}`}>{children}</ScopedRoot>

  return <AccountScopeContext.Provider value={value}>{body}</AccountScopeContext.Provider>
}

function ScopedRoot({ children }: { children: ReactNode }) {
  return <>{children}</>
}
